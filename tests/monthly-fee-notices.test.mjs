import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';

const originalFetch=globalThis.fetch;
const priorEnv=Object.fromEntries(['TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','VAPID_PUBLIC_KEY','VAPID_PRIVATE_KEY'].map(key=>[key,process.env[key]]));
let number=0;
const databaseClosers=[];
before(async()=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  process.env.VAPID_PUBLIC_KEY='fixture-only';process.env.VAPID_PRIVATE_KEY='fixture-only';
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:"export * from './app/lib/monthly-fee-notices';export {database,closeNoticeFixtureDatabase} from './app/lib/database';export {getNotificationsState} from './app/lib/notifications';",resolveDir:process.cwd()},outfile:'work/monthly-fee-notices-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'no-external-push',setup(b){
    b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeNoticeFixtureDatabase(){client?.close();client=null;}\n',loader:'ts'}));
    b.onResolve({filter:/^@block65\/webcrypto-web-push$/},()=>({path:'push',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export async function buildPushPayload(input){return {method:"POST",body:input.data}}'}));
  }}]});
});
// Close the real in-memory clients before native SQLite teardown on Windows.
after(()=>{for(const close of databaseClosers)close();globalThis.fetch=originalFetch;for(const [key,value]of Object.entries(priorEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});

async function fixture(){
  const app=await import(`../work/monthly-fee-notices-test.mjs?fixture=${++number}`),db=app.database;
  databaseClosers.push(app.closeNoticeFixtureDatabase);
  await db.batch([
    db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,is_admin INTEGER,client_id INTEGER)'),
    db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),
    db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY,client_id INTEGER,type TEXT,created_at TEXT,generated_code TEXT,total REAL,currency TEXT)'),
    db.prepare('CREATE TABLE monthly_fee_invoice_cycles(client_id INTEGER,service_month TEXT,due_date TEXT,document_id INTEGER,document_created_at TEXT,document_code TEXT,outcome TEXT,PRIMARY KEY(client_id,service_month))'),
    db.prepare('INSERT INTO auth_users VALUES(1,1,1,NULL)'),
  ]);
  await app.ensureMonthlyFeeNotices();
  const calls=[];let status=201;let fetchHook=null;
  globalThis.fetch=async(url,options)=>{calls.push({url,payload:JSON.parse(options.body)});if(fetchHook)return fetchHook(url,options);return new Response('',{status});};
  const cycle=async(id=1,outcome='created')=>{
    await db.batch([
      db.prepare('INSERT INTO clients VALUES(?,?,?)').bind(id,`Client ${id}`,`Brand ${id}`),
      db.prepare("INSERT INTO documents VALUES(?,?,'invoice','2026-12-25 11:00:00',?,40000.5,'EGP')").bind(id,id,`Client-AF${String(id).padStart(4,'0')}`),
      db.prepare("INSERT INTO monthly_fee_invoice_cycles VALUES(?,'2027-01','2026-12-25',?,'2026-12-25 11:00:00',?,?)").bind(id,id,`Client-AF${String(id).padStart(4,'0')}`,outcome),
    ]);
  };
  const subscribe=async(userId=1,endpoint=`https://push.invalid/${userId}`)=>db.prepare("INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) VALUES(?,?,'fixture','fixture')").bind(userId,endpoint).run();
  const rows=async(table)=> (await db.prepare(`SELECT * FROM ${table}`).all()).results;
  return {app,db,calls,cycle,subscribe,rows,setStatus:value=>{status=value;},setHook:fn=>{fetchHook=fn;}};
}
const now=Date.parse('2026-12-25T11:00:00Z');

test('monthly notices recover committed cycles, target active internal admins, and persist exactly once under concurrent retries',async()=>{
  const f=await fixture();await f.cycle();await f.cycle(2,'existing');
  await f.db.prepare('INSERT INTO auth_users VALUES(2,1,1,NULL),(3,0,1,NULL),(4,1,1,9),(5,1,0,NULL)').run();
  await f.subscribe(1);await f.subscribe(2);
  const results=await Promise.all([f.app.flushMonthlyFeeNotices(now),f.app.flushMonthlyFeeNotices(now)]);
  assert.equal(results.reduce((sum,r)=>sum+r.created,0),2);assert.equal(results.reduce((sum,r)=>sum+r.pushed,0),2);
  assert.equal(results.reduce((sum,r)=>sum+r.errors,0),0);assert.equal(f.calls.length,2);
  const bells=await f.rows('system_notifications');assert.equal(bells.length,2);
  assert.deepEqual(bells.map(b=>b.user_id).sort(),[1,2]);
  for(const bell of bells){assert.equal(bell.type,'document_invoice_created');assert.equal(bell.target_view,'invoice');assert.equal(bell.entity_id,1);assert.match(bell.message,/Brand 1.*Monthly Fees.*January 2027.*EGP 40,000\.50.*2026-12-25.*Send To/);assert.doesNotMatch(bell.message,/Draft/i);}
  for(const call of f.calls){assert.equal(new URL(call.payload.url,'https://fixture.test').searchParams.get('document'),'1');assert.equal(call.payload.tag,'document_invoice_created-1');}
  const again=await f.app.flushMonthlyFeeNotices(now+60_000);assert.equal(again.created,0);assert.equal(again.pushed,0);assert.equal(again.pending,0);
  await f.db.prepare('DELETE FROM system_notifications').run();
  const cleared=await f.app.flushMonthlyFeeNotices(now+120_000);assert.equal(cleared.created,0);assert.equal((await f.rows('monthly_fee_notice_receipts')).length,2);assert.equal((await f.rows('system_notifications')).length,0);assert.equal(f.calls.length,2);
});

test('a failed bell insert rolls back its receipt and is rediscovered without regenerating the invoice',async()=>{
  const f=await fixture();await f.cycle();await f.subscribe();
  await f.db.prepare("CREATE TRIGGER reject_monthly_bell BEFORE INSERT ON system_notifications BEGIN SELECT RAISE(ABORT,'isolated fixture failure'); END").run();
  const failed=await f.app.flushMonthlyFeeNotices(now);assert.equal(failed.errors,1);assert.equal(failed.pending,1);assert.equal((await f.rows('monthly_fee_notice_receipts')).length,0);assert.equal(f.calls.length,0);
  await f.db.prepare('DROP TRIGGER reject_monthly_bell').run();
  const recovered=await f.app.flushMonthlyFeeNotices(now+60_000);assert.equal(recovered.created,1);assert.equal(recovered.pushed,1);assert.equal(recovered.pending,0);assert.equal((await f.rows('documents')).length,1);
});

test('transient push failures retry the same bell after backoff and stop after acknowledgement',async()=>{
  const f=await fixture();await f.cycle();await f.subscribe();f.setStatus(503);
  const first=await f.app.flushMonthlyFeeNotices(now);assert.equal(first.created,1);assert.equal(first.pending,1);assert.equal(first.pushErrors,1);
  const bell=(await f.rows('system_notifications'))[0];
  assert.equal((await f.app.flushMonthlyFeeNotices(now+59_000)).pushed,0);assert.equal(f.calls.length,1);
  f.setStatus(201);const retry=await f.app.flushMonthlyFeeNotices(now+60_000);assert.equal(retry.created,0);assert.equal(retry.pushed,1);assert.equal(retry.pending,0);
  assert.equal((await f.rows('system_notifications'))[0].id,bell.id);assert.deepEqual(f.calls.map(c=>c.payload.id),[bell.id,bell.id]);
  await f.app.flushMonthlyFeeNotices(now+3_600_000);assert.equal(f.calls.length,2);
});

test('push attempts are bounded and clearing or deactivating cancels outstanding deliveries',async()=>{
  const f=await fixture();await f.cycle();await f.subscribe();f.setStatus(503);
  for(const offset of [0,60_000,360_000,1_260_000])await f.app.flushMonthlyFeeNotices(now+offset);
  const receipt=(await f.rows('monthly_fee_notice_receipts'))[0];assert.equal(receipt.attempts,4);assert.equal(receipt.push_state,'exhausted');assert.equal(f.calls.length,4);
  const finished=await f.app.flushMonthlyFeeNotices(now+2_000_000);assert.equal(finished.pending,0);assert.equal(finished.errors,0);assert.equal((await f.rows('system_notifications')).length,1);
  await f.cycle(2);await f.app.flushMonthlyFeeNotices(now+3_000_000);
  await f.db.prepare('DELETE FROM system_notifications WHERE entity_id=2').run();
  const cleared=await f.app.flushMonthlyFeeNotices(now+3_060_000);assert.equal(cleared.skipped,1);assert.equal(cleared.created,0);assert.equal(f.calls.length,5);
  await f.cycle(3);await f.app.flushMonthlyFeeNotices(now+4_000_000);
  await f.db.prepare('UPDATE auth_users SET active=0 WHERE id=1').run();
  const inactive=await f.app.flushMonthlyFeeNotices(now+4_060_000);assert.equal(inactive.skipped,1);assert.equal(f.calls.length,6);
});

test('unconfigured devices, no subscriptions and expired subscriptions are terminal while the bell stays available',async()=>{
  const f=await fixture();await f.cycle();
  const missingDevice=await f.app.flushMonthlyFeeNotices(now);assert.equal(missingDevice.skipped,1);assert.equal(missingDevice.pending,0);assert.equal(f.calls.length,0);
  await f.cycle(2);await f.subscribe();delete process.env.VAPID_PRIVATE_KEY;
  try{const unconfigured=await f.app.flushMonthlyFeeNotices(now+60_000);assert.equal(unconfigured.skipped,1);assert.equal(unconfigured.pending,0);}finally{process.env.VAPID_PRIVATE_KEY='fixture-only';}
  await f.cycle(3);f.setStatus(410);
  const expired=await f.app.flushMonthlyFeeNotices(now+120_000);assert.equal(expired.skipped,1);assert.equal(expired.pending,0);assert.equal((await f.rows('push_subscriptions'))[0].active,0);assert.equal((await f.rows('system_notifications')).length,3);
});

test('partial push success does not repeat successful devices and deleted or reused invoice identities are ignored',async()=>{
  const f=await fixture();await f.cycle();await f.subscribe(1,'https://push.invalid/success');await f.subscribe(1,'https://push.invalid/failure');
  f.setHook(async(url)=>new Response('',{status:String(url).endsWith('success')?201:503}));
  const partial=await f.app.flushMonthlyFeeNotices(now);assert.equal(partial.pushed,1);assert.equal(partial.pending,0);
  await f.app.flushMonthlyFeeNotices(now+60_000);assert.equal(f.calls.length,2);
  await f.cycle(2);await f.db.prepare("UPDATE documents SET created_at='2026-12-26 10:00:00' WHERE id=2").run();
  await f.cycle(3);await f.db.prepare('DELETE FROM documents WHERE id=3').run();
  const stale=await f.app.flushMonthlyFeeNotices(now+120_000);assert.equal(stale.created,0);assert.equal(stale.pending,0);
});

test('live leases prevent duplicate in-flight push, expired leases recover, and each invocation delivers at most eight notices',async()=>{
  const f=await fixture();await f.cycle();await f.subscribe();f.setStatus(503);
  await f.app.flushMonthlyFeeNotices(now);
  await f.db.prepare("UPDATE monthly_fee_notice_receipts SET lease_token='interrupted-worker',lease_until=?,next_attempt_at=0 WHERE client_id=1").bind(now+90_000).run();
  assert.equal((await f.app.flushMonthlyFeeNotices(now+60_000)).pending,1);assert.equal(f.calls.length,1);
  f.setStatus(201);assert.equal((await f.app.flushMonthlyFeeNotices(now+90_000)).pushed,1);assert.equal(f.calls.length,2);
  for(let id=2;id<=11;id++)await f.cycle(id);
  let active=0,maxActive=0;
  f.setHook(async()=>{active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,10));active--;return new Response('',{status:201});});
  const batch=await f.app.flushMonthlyFeeNotices(now+120_000);assert.equal(batch.created,10);assert.equal(batch.pushed,8);assert.equal(batch.pending,2);assert.equal(maxActive,4);
  const rest=await f.app.flushMonthlyFeeNotices(now+180_000);assert.equal(rest.created,0);assert.equal(rest.pushed,2);assert.equal(rest.pending,0);assert.equal((await f.rows('system_notifications')).length,11);
});

test('an administrator deactivated between queue cleanup and push claim receives no stale push',async()=>{
  const f=await fixture();await f.cycle();await f.subscribe();
  const prepare=f.db.prepare.bind(f.db);
  f.db.prepare=sql=>{
    const statement=prepare(sql);
    if(sql.includes('RETURNING attempts')){
      const bind=statement.bind.bind(statement);
      statement.bind=(...args)=>{
        const bound=bind(...args),first=bound.first.bind(bound);
        bound.first=async()=>{await prepare('UPDATE auth_users SET active=0 WHERE id=1').run();return first();};
        return bound;
      };
    }
    return statement;
  };
  try{const raced=await f.app.flushMonthlyFeeNotices(now);assert.equal(raced.created,1);assert.equal(raced.pushed,0);assert.equal(f.calls.length,0);}
  finally{f.db.prepare=prepare;}
  const cleanup=await f.app.flushMonthlyFeeNotices(now+60_000);assert.equal(cleanup.skipped,1);assert.equal(cleanup.pending,0);
});
