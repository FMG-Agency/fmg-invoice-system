import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';

const noticeResult={created:0,pushed:0,pending:0,errors:0,pushErrors:0,exhausted:0,skipped:0};
let fixtureNumber=0;
const databaseClosers=[];
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

before(async()=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:"export * from './app/lib/monthly-fee-scheduler';export {database,closeSchedulerFixtureDatabase} from './app/lib/database';",resolveDir:process.cwd()},outfile:'work/monthly-fee-scheduler-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-monthly-workers',setup(builder){
    builder.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeSchedulerFixtureDatabase(){client?.close();client=null;}\n',loader:'ts'}));
    builder.onResolve({filter:/monthly-fee-invoices$/},()=>({path:'invoices',namespace:'scheduler-fixture'}));
    builder.onResolve({filter:/monthly-fee-notices$/},()=>({path:'notices',namespace:'scheduler-fixture'}));
    builder.onLoad({filter:/.*/,namespace:'scheduler-fixture'},({path})=>({contents:path==='invoices'?"export async function runMonthlyFeeInvoices(date){const f=globalThis.monthlySchedulerFixture;f.generationCalls.push(date);return f.generate(date);}":"export async function flushMonthlyFeeNotices(now){const f=globalThis.monthlySchedulerFixture;f.noticeCalls.push(now);return f.flush(now);}"}));
  }}]});
  await build({stdin:{contents:"export {GET as monthlyRoute} from './app/api/cron/monthly-fees/route';export {GET as taskRoute} from './app/api/cron/task-reminders/route';",resolveDir:process.cwd()},outfile:'work/monthly-fee-scheduler-routes-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-cron-workers',setup(builder){
    builder.onResolve({filter:/monthly-fee-scheduler$/},()=>({path:'monthly',namespace:'route-fixture'}));
    builder.onResolve({filter:/task-reminders$/},()=>({path:'tasks',namespace:'route-fixture'}));
    builder.onResolve({filter:/client-trial-notices$/},()=>({path:'trials',namespace:'route-fixture'}));
    builder.onLoad({filter:/.*/,namespace:'route-fixture'},({path})=>({contents:path==='monthly'?"export async function runScheduledMonthlyFees(){const f=globalThis.monthlySchedulerRoutes;f.monthlyCalls++;return f.monthly();}":path==='tasks'?"export async function runTaskReminders(){const f=globalThis.monthlySchedulerRoutes;f.taskCalls++;return f.tasks();}":"export async function runClientTrialNotices(){return {created:0,pushed:0,pending:0,errors:0,pushErrors:0,skipped:0,exhausted:0}}"}));
  }}]});
});

// Close real in-memory clients explicitly; the injected helper exists only in
// the bundled test fixture, avoiding native SQLite teardown races on Windows.
after(()=>{for(const close of databaseClosers)close();});

async function fixture(){
  const app=await import(`../work/monthly-fee-scheduler-test.mjs?fixture=${++fixtureNumber}`);
  databaseClosers.push(app.closeSchedulerFixtureDatabase);
  const control={generationCalls:[],noticeCalls:[],generate:async date=>({date,created:2,existing:1,errors:0}),flush:async()=>({...noticeResult})};
  globalThis.monthlySchedulerFixture=control;
  return {app,db:app.database,control};
}

test('billing clock follows Cairo 13:00 in winter, summer and on both daylight-saving transitions',async()=>{
  const {app}=await fixture();
  for(const [instant,date,hour,minute] of [
    ['2026-12-24T10:59:59Z','2026-12-24',12,59],['2026-12-24T11:00:00Z','2026-12-24',13,0],
    ['2026-07-01T09:59:59Z','2026-07-01',12,59],['2026-07-01T10:00:00Z','2026-07-01',13,0],
    ['2026-04-23T11:00:00Z','2026-04-23',13,0],['2026-04-24T10:00:00Z','2026-04-24',13,0],
    ['2026-10-29T10:00:00Z','2026-10-29',13,0],['2026-10-30T11:00:00Z','2026-10-30',13,0],
    ['2026-12-24T22:01:00Z','2026-12-25',0,1],
  ])assert.deepEqual(app.billingClock(new Date(instant)),{date,hour,minute},instant);
});

test('before 13:00 does no database or generator/notification work, and both seasons start exactly at 13:00',async()=>{
  for(const [early,onTime,date] of [['2026-12-24T10:59:59Z','2026-12-24T11:00:00Z','2026-12-24'],['2026-07-01T09:59:59Z','2026-07-01T10:00:00Z','2026-07-01']]){
    const {app,db,control}=await fixture();
    delete process.env.TURSO_DATABASE_URL;
    try{assert.deepEqual(await app.runScheduledMonthlyFees(new Date(early)),{date,created:0,existing:0,errors:0,skipped:'before-schedule'});}
    finally{process.env.TURSO_DATABASE_URL='file::memory:';}
    assert.deepEqual(control.generationCalls,[]);assert.deepEqual(control.noticeCalls,[]);
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='monthly_fee_daily_runs'").first(),null);
    const result=await app.runScheduledMonthlyFees(new Date(onTime));
    assert.equal(result.created,2);assert.equal(result.errors,0);assert.deepEqual(control.generationCalls,[date]);
    assert.deepEqual(control.noticeCalls,[Date.parse(onTime)]);
    assert.ok((await db.prepare('SELECT completed_at FROM monthly_fee_daily_runs WHERE date=?').bind(date).first()).completed_at);
  }
});

test('simultaneous minute and fallback runs share one lease and completed days never regenerate',async()=>{
  const {app,db,control}=await fixture(),entered=deferred(),release=deferred();
  control.generate=async date=>{entered.resolve();await release.promise;return {date,created:2,existing:1,errors:0};};
  const running=app.runScheduledMonthlyFees(new Date('2026-12-24T11:00:00Z'));
  await entered.promise;
  const competitors=await Promise.all(Array.from({length:3},()=>app.runScheduledMonthlyFees(new Date('2026-12-24T11:01:00Z'))));
  assert.ok(competitors.every(result=>result.skipped==='running'));
  assert.equal(control.generationCalls.length,1);assert.equal(control.noticeCalls.length,0);
  release.resolve();await running;
  const completed=await db.prepare("SELECT * FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first();
  assert.ok(completed.completed_at);assert.equal(completed.created,2);assert.equal(completed.existing,1);
  assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T20:00:00Z'))).skipped,'completed');
  assert.equal(control.generationCalls.length,1);assert.equal(control.noticeCalls.length,1);
  assert.deepEqual(await db.prepare("SELECT * FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first(),completed);
  await app.runScheduledMonthlyFees(new Date('2026-12-25T11:00:00Z'));
  assert.deepEqual(control.generationCalls,['2026-12-24','2026-12-25']);
});

test('generator errors, notification errors and pending push retries leave the day retryable after one minute',async t=>{
  for(const failure of ['generator error','notification error','pending push'])await t.test(failure,async()=>{
    const {app,db,control}=await fixture();
    control.generate=async date=>({date,created:control.generationCalls.length===1?2:0,existing:0,errors:failure==='generator error'&&control.generationCalls.length===1?1:0});
    control.flush=async()=>({...noticeResult,errors:failure==='notification error'&&control.noticeCalls.length===1?1:0,pending:failure==='pending push'&&control.noticeCalls.length===1?1:0,pushErrors:failure==='pending push'&&control.noticeCalls.length===1?1:0});
    const first=await app.runScheduledMonthlyFees(new Date('2026-12-24T11:00:00Z'));
    assert.equal(first.errors,failure==='pending push'?0:1);
    assert.equal((await db.prepare("SELECT completed_at FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first()).completed_at,null);
    assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T11:00:59Z'))).skipped,'running');
    assert.equal(control.generationCalls.length,1);
    const retry=await app.runScheduledMonthlyFees(new Date('2026-12-24T11:01:00Z'));
    assert.equal(retry.errors,0);assert.equal(retry.notices.pending,0);
    const saved=await db.prepare("SELECT * FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first();
    assert.ok(saved.completed_at);assert.equal(saved.created,2);assert.equal(saved.errors,0);
    assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T11:02:00Z'))).skipped,'completed');
    assert.equal(control.generationCalls.length,2);assert.equal(control.noticeCalls.length,2);
  });
});

test('thrown worker failures release into a one-minute retry without marking the day complete',async t=>{
  for(const worker of ['generate','flush'])await t.test(worker,async()=>{
    const {app,db,control}=await fixture(),normal=control[worker];let first=true;
    control[worker]=async(...args)=>{if(first){first=false;throw new Error('Synthetic worker failure');}return normal(...args);};
    await assert.rejects(()=>app.runScheduledMonthlyFees(new Date('2026-12-24T11:00:00Z')),/Synthetic worker failure/);
    const failed=await db.prepare("SELECT * FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first();
    assert.equal(failed.completed_at,null);assert.equal(failed.errors,1);
    assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T11:00:30Z'))).skipped,'running');
    assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T11:01:00Z'))).errors,0);
    assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T11:02:00Z'))).skipped,'completed');
  });
});

test('an expired lease is reclaimed and a late original worker cannot overwrite the newer completion',async()=>{
  const {app,db,control}=await fixture(),entered=deferred(),release=deferred();
  control.generate=async date=>{if(control.generationCalls.length===1){entered.resolve();await release.promise;return {date,created:1,existing:0,errors:0};}return {date,created:4,existing:0,errors:0};};
  const stale=app.runScheduledMonthlyFees(new Date('2026-12-24T11:00:00Z'));await entered.promise;
  const fresh=await app.runScheduledMonthlyFees(new Date('2026-12-24T11:03:01Z'));
  assert.equal(fresh.created,4);
  const completed=await db.prepare("SELECT * FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first();
  assert.ok(completed.completed_at);assert.equal(completed.created,4);
  release.resolve();await stale;
  assert.deepEqual(await db.prepare("SELECT * FROM monthly_fee_daily_runs WHERE date='2026-12-24'").first(),completed);
  assert.equal((await app.runScheduledMonthlyFees(new Date('2026-12-24T11:04:00Z'))).skipped,'completed');
  assert.equal(control.generationCalls.length,2);
});

test('both cron routes reject missing and incorrect credentials before invoking either worker',async t=>{
  const app=await import('../work/monthly-fee-scheduler-routes-test.mjs');
  const previous={TASK_REMINDER_SECRET:process.env.TASK_REMINDER_SECRET,CRON_SECRET:process.env.CRON_SECRET};
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  const control={monthlyCalls:0,taskCalls:0,monthly:async()=>({date:'2026-12-24',created:1,existing:0,errors:0}),tasks:async()=>({sent:7})};globalThis.monthlySchedulerRoutes=control;
  for(const [fn,path,key] of [[app.monthlyRoute,'monthly-fees','CRON_SECRET'],[app.taskRoute,'task-reminders','TASK_REMINDER_SECRET']]){
    delete process.env[key];
    assert.equal((await fn(new Request(`https://fixture.test/api/cron/${path}`))).status,401);
    process.env[key]='fixture-'+key;
    assert.equal((await fn(new Request(`https://fixture.test/api/cron/${path}`,{headers:{authorization:'Bearer incorrect'}}))).status,401);
    assert.equal((await fn(new Request(`https://fixture.test/api/cron/${path}`))).status,401);
  }
  assert.equal(control.monthlyCalls,0);assert.equal(control.taskCalls,0);
  const monthly=await app.monthlyRoute(new Request('https://fixture.test/api/cron/monthly-fees',{headers:{authorization:'Bearer fixture-CRON_SECRET'}}));
  assert.equal(monthly.status,200);assert.equal((await monthly.json()).monthlyInvoices.created,1);assert.match(monthly.headers.get('cache-control'),/no-store/);
  const tasks=await app.taskRoute(new Request('https://fixture.test/api/cron/task-reminders',{headers:{authorization:'Bearer fixture-TASK_REMINDER_SECRET'}}));
  assert.equal(tasks.status,200);const taskData=await tasks.json();assert.equal(taskData.sent,7);assert.equal(taskData.monthlyInvoices.created,1);assert.match(tasks.headers.get('cache-control'),/no-store/);
  assert.equal(control.monthlyCalls,2);assert.equal(control.taskCalls,1);

  control.monthly=async()=>{throw new Error('Synthetic billing failure');};
  const billingFailed=await app.taskRoute(new Request('https://fixture.test/api/cron/task-reminders',{headers:{authorization:'Bearer fixture-TASK_REMINDER_SECRET'}}));
  assert.equal(billingFailed.status,200);const failureData=await billingFailed.json();assert.equal(failureData.sent,7);assert.equal(failureData.monthlyInvoices.errors,1);
  assert.equal(control.monthlyCalls,3);assert.equal(control.taskCalls,2);
  control.monthly=async()=>({date:'2026-12-24',created:0,existing:0,errors:2});
  const partialFailure=await app.taskRoute(new Request('https://fixture.test/api/cron/task-reminders',{headers:{authorization:'Bearer fixture-TASK_REMINDER_SECRET'}}));
  assert.equal(partialFailure.status,200);assert.equal((await partialFailure.json()).sent,7);
  const fallbackFailure=await app.monthlyRoute(new Request('https://fixture.test/api/cron/monthly-fees',{headers:{authorization:'Bearer fixture-CRON_SECRET'}}));
  assert.equal(fallbackFailure.status,500);
});
