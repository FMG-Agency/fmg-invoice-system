import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,readdir} from 'node:fs/promises';

test('internal Treasury transfers preserve financial totals, enforce available funds and retain cancellation history',async t=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:`export {POST as authenticate} from './app/api/auth/route';
    export {POST as accountView} from './app/api/account-view/route';
    export {GET as stateGET} from './app/api/state/route';
    export {GET as ledgerGET} from './app/api/client-ledger/route';
    export {GET as treasuryGET,POST as treasuryPOST} from './app/api/treasury/route';
    export {GET as trashGET,POST as trashPOST} from './app/api/trash/route';
    export {purgeExpiredTrash} from './app/lib/trash';
    export {database,closeTestDatabase} from './app/lib/database';`,resolveDir:process.cwd()},outfile:'work/treasury-transfers-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-transfer-services',setup(b){
    b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export async function put(){return {url:'fixture'}}export async function del(){}export async function get(){return null}"}));
    b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeTestDatabase(){client?.close();client=null;}\n',loader:'ts'}));
  }}]});
  const app=await import('../work/treasury-transfers-test.mjs'),db=app.database;t.after(()=>app.closeTestDatabase());
  for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(s=>s.trim()))await db.prepare(sql).run();
  const req=(url,cookie='',body,headers={})=>new Request('https://fixture.test'+url,{method:body===undefined?'GET':'POST',headers:{cookie,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const password='IsolatedTransferFixture123';
  const setup=await app.authenticate(req('/api/auth','',{action:'setup',username:'transfer-admin',password}));assert.equal(setup.status,201);const adminCookie=setup.headers.get('set-cookie').split(';')[0];
  const initialized=await app.stateGET(req('/api/state',adminCookie));assert.equal(initialized.status,200,await initialized.clone().text());
  await db.prepare("INSERT INTO clients(id,name,company_name,owner_name,phone,email,address,notes,lifecycle_status) VALUES(1,'Transfer fixture','Transfer fixture','Owner','','','','','active')").run();
  const template=await db.prepare('SELECT password_hash,password_salt,password_iterations FROM auth_users WHERE id=1').first();
  const users=[[2,'transfer-finance','Finance',null,['finance']],[3,'transfer-staff','Team Member',null,['clients']],[4,'transfer-owner','Client Owner',1,['client_portal','finance']]];
  for(const [id,username,role,clientId,permissions] of users)await db.prepare('INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,active,permissions_json,client_id) VALUES(?,?,?,?,?,?,?,0,1,?,?)').bind(id,username,username,role,template.password_hash,template.password_salt,template.password_iterations,JSON.stringify(permissions),clientId).run();
  const cookies={};
  for(const [,username,,clientId] of users){const response=await app.authenticate(req('/api/auth','',{action:'login',username,password,accountType:clientId===null?'team':'client'}));assert.equal(response.status,200);cookies[username]=response.headers.get('set-cookie').split(';')[0];}
  const financeCookie=cookies['transfer-finance'];
  const read=async(month,cookie=adminCookie)=>{const response=await app.treasuryGET(req('/api/treasury?month='+month,cookie));assert.equal(response.status,200,await response.clone().text());return response.json();};
  const post=async(body,cookie=adminCookie,headers={})=>{if(['editTransfer','deleteTransfer'].includes(body.action)&&body.expectedRevision===undefined){const row=await db.prepare('SELECT revision FROM treasury_transfers WHERE id=?').bind(body.id).first();body={...body,expectedRevision:Number(row?.revision??0)};}const response=await app.treasuryPOST(req('/api/treasury',cookie,body,headers));return {status:response.status,data:await response.json()};};
  const mutate=async(month,body,cookie=adminCookie)=>{const state=await read(month);const response=await post({month,version:state.version,...body},cookie);assert.equal(response.status,200,JSON.stringify(response.data));return response.data;};
  const ledger=async()=>{const response=await app.ledgerGET(req('/api/client-ledger?year=2026&currency=EGP&clientId=1',adminCookie));assert.equal(response.status,200);return response.json();};
  const initial=await read('2026-12');await ledger();
  const insta=initial.methods.find(m=>m.name==='InstaPay'),cash=initial.methods.find(m=>m.name==='نقدي');assert.ok(insta&&cash);
  const income=initial.categories.find(c=>c.kind==='income'),expense=initial.categories.find(c=>c.kind==='expense');
  const incomeSub=initial.subcategories.find(c=>c.categoryId===income.id),expenseSub=initial.subcategories.find(c=>c.categoryId===expense.id);
  const open=async(month,instaCents=100000,cashCents=50000)=>mutate(month,{action:'opening',amountCents:instaCents+cashCents,balances:[{methodId:insta.id,amountCents:instaCents},{methodId:cash.id,amountCents:cashCents}]});
  const ordinary=(month,kind,amountCents,methodId,date=month+'-05',clientId=null)=>({action:'save',id:crypto.randomUUID(),editing:false,date,kind,categoryId:kind==='income'?income.id:expense.id,subcategoryId:kind==='income'?incomeSub.id:expenseSub.id,methodId,amountCents,description:'Ordinary signed movement',party:'',reference:'TRANSFER-SOURCE',clientId,workOrderId:null});
  const transfer=(month,amountCents=20000,fromMethodId=insta.id,toMethodId=cash.id,date=month+'-10')=>({action:'transfer',id:crypto.randomUUID(),month,date,fromMethodId,toMethodId,amountCents,note:'تحويل داخلي للاختبار',reference:'TRANSFER-TEST'});
  const wallet=(state,id)=>state.balances.find(b=>b.methodId===id);
  const totals=state=>({opening:state.openingCents,income:state.incomeCents,expense:state.expenseCents,closing:state.closingCents,entries:state.entries});
  const sources=async()=>({entries:(await db.prepare('SELECT * FROM treasury_entries ORDER BY id').all()).results,transactions:(await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results,documents:(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,ledger:await ledger()});
  const edit=body=>({...body,action:'editTransfer'});
  const trashFor=async id=>db.prepare("SELECT * FROM trash_items WHERE source_table='treasury_transfers' AND source_id=? ORDER BY id DESC LIMIT 1").bind(id).first();
  const restore=async(id,cookie=adminCookie,headers={})=>{const response=await app.trashPOST(req('/api/trash',cookie,{action:'restore',id},headers));return {status:response.status,data:await response.json()};};
  let firstTransfer,secondTransfer;

  await t.test('both directions change only wallet allocations and keep signed income, expenses and client accounts unchanged',async()=>{
    await open('2026-12');
    for(const entry of [ordinary('2026-12','income',10000,insta.id,'2026-12-05',1),ordinary('2026-12','income',-2000,cash.id,'2026-12-05',1),ordinary('2026-12','expense',-3000,insta.id),ordinary('2026-12','expense',5000,cash.id)])await mutate('2026-12',entry);
    const before=await read('2026-12'),beforeSources=await sources();
    assert.equal(before.incomeCents,8000);assert.equal(before.expenseCents,2000);assert.equal(before.closingCents,156000);assert.equal(wallet(before,insta.id).closingCents,113000);assert.equal(wallet(before,cash.id).closingCents,43000);
    firstTransfer=transfer('2026-12');
    let state=await mutate('2026-12',firstTransfer,financeCookie);
    assert.equal(wallet(state,insta.id).closingCents,93000);assert.equal(wallet(state,cash.id).closingCents,63000);
    secondTransfer=transfer('2026-12',7000,cash.id,insta.id,'2026-12-11');state=await mutate('2026-12',secondTransfer);
    assert.equal(wallet(state,insta.id).closingCents,100000);assert.equal(wallet(state,cash.id).closingCents,56000);
    assert.equal(wallet(state,insta.id).transferOutCents,20000);assert.equal(wallet(state,insta.id).transferInCents,7000);assert.equal(wallet(state,cash.id).transferInCents,20000);assert.equal(wallet(state,cash.id).transferOutCents,7000);
    assert.equal(state.transfers.length,2);assert.equal(state.transfers.filter(row=>row.cancelledAt===null).length,2);
    const recorded=state.transfers.find(row=>row.id===firstTransfer.id);assert.equal(recorded.note,firstTransfer.note);assert.equal(recorded.reference,firstTransfer.reference);assert.equal(recorded.fromMethodName,'InstaPay');assert.equal(recorded.toMethodName,'نقدي');assert.ok(recorded.author&&recorded.createdAt);
    assert.deepEqual(totals(state),totals(before));assert.deepEqual(await sources(),beforeSources);
    assert.equal(state.balances.reduce((sum,row)=>sum+row.closingCents,0),state.closingCents);
  });

  await t.test('exact UUID replays are idempotent, changed payloads conflict and concurrent transfers cannot overspend',async()=>{
    let state=await read('2026-12');const before=structuredClone(state);
    assert.equal((await post({...firstTransfer,version:0})).status,200,'Retry of the same transfer succeeds even with its old version');
    assert.deepEqual(await read('2026-12'),before);
    for(const changed of [{amountCents:20001},{fromMethodId:cash.id,toMethodId:insta.id},{note:'Changed note'},{month:'2026-11',date:'2026-11-10'}])assert.equal((await post({...firstTransfer,version:state.version,...changed})).status,409);
    await open('2026-02',10000,0);state=await read('2026-02');
    const requests=[transfer('2026-02',7000),transfer('2026-02',7000)];
    const results=await Promise.all(requests.map(body=>post({...body,version:state.version})));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    state=await read('2026-02');assert.equal(state.transfers.length,1);assert.equal(wallet(state,insta.id).closingCents,3000);assert.equal(wallet(state,cash.id).closingCents,7000);
    const losing=requests[results.findIndex(r=>r.status!==200)];assert.ok([400,409].includes((await post({...losing,version:state.version})).status));assert.deepEqual(await read('2026-02'),state);
  });

  await t.test('validates dates, methods, positive cents and explicit opening balances before writing',async()=>{
    const state=await read('2026-12'),body={...transfer('2026-12',1),version:state.version};
    for(const invalid of [{amountCents:0},{amountCents:-1},{amountCents:1.1},{amountCents:100_000_000_001},{fromMethodId:cash.id,toMethodId:cash.id},{fromMethodId:999999},{toMethodId:999999},{date:'2026-11-30'},{date:'2026-12-32'},{month:'2026-13'},{id:'invalid'}])assert.equal((await post({...body,...invalid})).status,400,JSON.stringify(invalid));
    assert.deepEqual(await read('2026-12'),state);
    const unset=await read('2026-01');assert.equal(unset.openingSet,false);assert.ok([400,409].includes((await post({...transfer('2026-01',1),version:unset.version})).status));assert.deepEqual(await read('2026-01'),unset);
    await mutate('2026-01',{action:'opening',amountCents:10000});const unallocated=await read('2026-01');
    assert.ok([400,409].includes((await post({...transfer('2026-01',1),version:unallocated.version})).status),'Unallocated opening funds cannot be spent from a named wallet');assert.deepEqual(await read('2026-01'),unallocated);
  });

  await t.test('simultaneous exact creation and cancellation retries each apply only once',async()=>{
    let state=await open('2026-07',50000,0);const created=transfer('2026-07',10000),version=state.version;
    const attempts=await Promise.all([post({...created,version}),post({...created,version})]);assert.deepEqual(attempts.map(r=>r.status),[200,200]);
    state=await read('2026-07');assert.equal(state.version,version+1);assert.equal(state.transfers.length,1);assert.equal(wallet(state,insta.id).closingCents,40000);assert.equal(wallet(state,cash.id).closingCents,10000);
    const cancel={action:'cancelTransfer',id:created.id,month:'2026-07',version:state.version,reason:'Duplicate cancellation retry'};
    const cancellations=await Promise.all([post(cancel),post(cancel)]);assert.deepEqual(cancellations.map(r=>r.status),[200,200]);
    state=await read('2026-07');assert.equal(state.version,version+2);assert.equal(state.transfers.length,1);assert.ok(state.transfers[0].cancelledAt);assert.equal(wallet(state,insta.id).closingCents,50000);assert.equal(wallet(state,cash.id).closingCents,0);
    assert.equal((await post(cancel)).status,200);assert.equal((await post({...cancel,reason:'Changed reason'})).status,409);assert.equal((await post({...created,version})).status,200);assert.deepEqual(await read('2026-07'),state);
  });

  await t.test('funds are available on the transfer date and backdating cannot spend future income or create a later deficit',async()=>{
    await open('2026-03',0,0);await mutate('2026-03',ordinary('2026-03','income',10000,insta.id,'2026-03-20'));
    let state=await read('2026-03');assert.ok([400,409].includes((await post({...transfer('2026-03',1000),version:state.version})).status));assert.deepEqual(await read('2026-03'),state);
    state=await mutate('2026-03',transfer('2026-03',1000,insta.id,cash.id,'2026-03-20'));assert.equal(wallet(state,insta.id).closingCents,9000);assert.equal(wallet(state,cash.id).closingCents,1000);
    await open('2026-04',10000,0);await mutate('2026-04',ordinary('2026-04','expense',9000,insta.id,'2026-04-15'));await mutate('2026-04',ordinary('2026-04','income',10000,insta.id,'2026-04-20'));
    state=await read('2026-04');assert.ok([400,409].includes((await post({...transfer('2026-04',2000),version:state.version})).status),'A backdated transfer must not overdraw the source wallet on a subsequent existing movement day');assert.deepEqual(await read('2026-04'),state);
  });

  await t.test('cancellation reverses allocations, retains audit history and refuses to reverse funds already spent',async()=>{
    const before=await read('2026-12'),beforeSources=await sources();
    let state=await mutate('2026-12',{action:'cancelTransfer',id:secondTransfer.id,reason:'Wrong destination selected'},financeCookie);
    assert.equal(wallet(state,insta.id).closingCents,93000);assert.equal(wallet(state,cash.id).closingCents,63000);assert.equal(state.transfers.length,2);
    const cancelled=state.transfers.find(row=>row.id===secondTransfer.id);assert.ok(cancelled.cancelledAt&&cancelled.cancelledBy);assert.equal(cancelled.cancellationReason,'Wrong destination selected');assert.equal(cancelled.amountCents,7000);assert.equal(cancelled.fromMethodId,cash.id);assert.equal(cancelled.toMethodId,insta.id);
    assert.deepEqual(totals(state),totals(before));assert.deepEqual(await sources(),beforeSources);
    const afterCancel=structuredClone(state);const replay=await post({...secondTransfer,version:state.version});assert.equal(replay.status,200);assert.deepEqual(await read('2026-12'),afterCancel,'Original request replay cannot reactivate a cancelled transfer');
    await mutate('2026-12',{action:'cancelTransfer',id:firstTransfer.id,reason:'Reverse test transfer'});state=await read('2026-12');assert.equal(wallet(state,insta.id).closingCents,113000);assert.equal(wallet(state,cash.id).closingCents,43000);assert.equal(wallet(state,insta.id).transferInCents??0,0);assert.equal(wallet(state,cash.id).transferInCents??0,0);
    await open('2026-05',10000,0);const funded=transfer('2026-05',10000);await mutate('2026-05',funded);const spending=ordinary('2026-05','expense',9000,cash.id,'2026-05-12');await mutate('2026-05',spending);
    state=await read('2026-05');assert.ok([400,409].includes((await post({action:'cancelTransfer',id:funded.id,month:'2026-05',version:state.version,reason:'Spent funds must not reverse'})).status));assert.deepEqual(await read('2026-05'),state);
    await mutate('2026-05',{action:'delete',id:spending.id});state=await mutate('2026-05',{action:'cancelTransfer',id:funded.id,reason:'Funds now available'});assert.equal(wallet(state,insta.id).closingCents,10000);assert.equal(wallet(state,cash.id).closingCents,0);
  });

  await t.test('prior-month balances carry transfer allocation without counting it as income or expense',async()=>{
    const prior=await read('2026-02'),next=await read('2026-03');assert.equal(next.previousClosingCents,prior.closingCents);assert.deepEqual(next.previousBalances,prior.balances);
    const priorMonth=await open('2026-09',30000,10000);await mutate('2026-09',transfer('2026-09',12000));const closed=await read('2026-09');
    assert.equal(closed.closingCents,priorMonth.closingCents);const following=await read('2026-10');assert.deepEqual(following.previousBalances,closed.balances);
    const carried=await mutate('2026-10',{action:'opening',amountCents:following.previousClosingCents,balances:following.previousBalances.filter(b=>b.methodId!==null).map(b=>({methodId:b.methodId,amountCents:b.closingCents}))});
    assert.equal(wallet(carried,insta.id).openingCents,18000);assert.equal(wallet(carried,cash.id).openingCents,22000);assert.equal(carried.closingCents,40000);assert.equal(carried.incomeCents,0);assert.equal(carried.expenseCents,0);assert.equal(carried.transfers.length,0);
  });

  await t.test('injected transfer creation and cancellation failures roll back history, month version and balances',async()=>{
    await open('2026-06',50000,0);let before=await read('2026-06');const beforeSources=await sources();
    await db.prepare("CREATE TRIGGER reject_transfer_insert BEFORE INSERT ON treasury_transfers BEGIN SELECT RAISE(ABORT,'fixture rejects transfer'); END").run();
    let response;const originalError=console.error;
    try{console.error=()=>{};response=await post({...transfer('2026-06',10000),version:before.version});}finally{console.error=originalError;await db.prepare('DROP TRIGGER reject_transfer_insert').run();}
    assert.equal(response.status,500);assert.deepEqual(await read('2026-06'),before);assert.deepEqual(await sources(),beforeSources);
    const created=transfer('2026-06',10000);await mutate('2026-06',created);before=await read('2026-06');
    await db.prepare("CREATE TRIGGER reject_transfer_cancel BEFORE UPDATE ON treasury_transfers BEGIN SELECT RAISE(ABORT,'fixture rejects cancellation'); END").run();
    try{console.error=()=>{};response=await post({action:'cancelTransfer',id:created.id,month:'2026-06',version:before.version,reason:'Atomic cancellation'});}finally{console.error=originalError;await db.prepare('DROP TRIGGER reject_transfer_cancel').run();}
    assert.equal(response.status,500);assert.deepEqual(await read('2026-06'),before);assert.deepEqual(await sources(),beforeSources);
  });

  await t.test('real authorization denies clients, nonfinance staff, account previews, anonymous and cross-origin writes',async()=>{
    const before=await read('2026-06'),body={...transfer('2026-06',100),version:before.version};
    const preview=await app.accountView(req('/api/account-view',adminCookie,{userId:2}));assert.equal(preview.status,200);const previewCookie=adminCookie+'; '+preview.headers.get('set-cookie').split(';')[0];
    for(const cookie of [cookies['transfer-staff'],cookies['transfer-owner']]){
      assert.equal((await post(body,cookie)).status,403);assert.equal((await app.treasuryGET(req('/api/treasury?month=2026-06',cookie))).status,403);
      assert.equal((await post({action:'cancelTransfer',id:before.transfers[0].id,month:'2026-06',version:before.version,reason:'Forbidden'},cookie)).status,403);
    }
    assert.ok([401,403].includes((await post(body,previewCookie)).status));assert.equal((await post(body,'')).status,401);assert.equal((await post(body,financeCookie,{origin:'https://other.test'})).status,403);
    assert.deepEqual(await read('2026-06'),before);assert.equal((await app.treasuryGET(req('/api/treasury?month=2026-06',financeCookie))).status,200);
  });

  await t.test('editing amount, direction, wallet, date and note updates one transfer and leaves all ordinary financial sources unchanged',async()=>{
    const month='2027-01',bank=initial.methods.find(method=>method.name==='تحويل بنكي');assert.ok(bank);
    const baseline=await open(month),beforeSources=await sources(),created=transfer(month);let state=await mutate(month,created,financeCookie);
    const original=state.transfers.find(row=>row.id===created.id);
    const changes=[
      [{amountCents:30000},70000,80000,0],
      [{amountCents:10000},90000,60000,0],
      [{amountCents:10000,fromMethodId:cash.id,toMethodId:insta.id},110000,40000,0],
      [{amountCents:15000,fromMethodId:insta.id,toMethodId:bank.id},85000,50000,15000],
      [{amountCents:15000,fromMethodId:insta.id,toMethodId:bank.id,note:'Updated transfer note',reference:'UPDATED-REF',date:month+'-09'},85000,50000,15000],
    ];
    for(const [change,instaBalance,cashBalance,bankBalance] of changes){const revision=state.transfers[0].revision;state=await mutate(month,edit({...created,...change}),financeCookie);assert.equal(state.transfers.length,1);const row=state.transfers[0];assert.equal(row.id,created.id);assert.equal(row.createdAt,original.createdAt);assert.equal(row.author,original.author);assert.equal(row.revision,revision+1);assert.ok(row.updatedAt&&row.updatedBy);assert.equal(wallet(state,insta.id).closingCents,instaBalance);assert.equal(wallet(state,cash.id).closingCents,cashBalance);assert.equal(wallet(state,bank.id).closingCents,bankBalance);assert.deepEqual(totals(state),totals(baseline));assert.deepEqual(await sources(),beforeSources);}
    assert.equal(state.transfers[0].note,'Updated transfer note');assert.equal(state.transfers[0].reference,'UPDATED-REF');assert.equal(state.transfers[0].date,month+'-09');
    const staleVersion=state.version,staleRevision=state.transfers[0].revision;state=await mutate(month,edit({...created,amountCents:12000}));assert.equal((await post({...edit({...created,amountCents:14000}),version:staleVersion})).status,409);
    for(const action of [edit({...created,amountCents:14000}),{action:'deleteTransfer',month,id:created.id}])assert.equal((await post({...action,version:state.version,expectedRevision:staleRevision})).status,409,'A current month version does not authorize a stale transfer revision');assert.deepEqual(await read(month),state);
  });

  await t.test('edits validate the net replacement, including a spent destination and changes to the effective date',async()=>{
    const month='2027-02';await open(month,10000,0);const created=transfer(month,5000);await mutate(month,created);await mutate(month,ordinary(month,'expense',4500,cash.id,month+'-12'));
    let state=await mutate(month,edit({...created,amountCents:6000}));assert.equal(wallet(state,insta.id).closingCents,4000);assert.equal(wallet(state,cash.id).closingCents,1500);
    for(const action of [edit({...created,amountCents:4000}),{action:'deleteTransfer',id:created.id,month}]){assert.ok([400,409].includes((await post({...action,version:state.version})).status));assert.deepEqual(await read(month),state);}
    await mutate(month,ordinary(month,'expense',2000,cash.id,month+'-13'));state=await read(month);const negativeWallets=state.balances;assert.equal(wallet(state,cash.id).closingCents,-500);state=await mutate(month,edit({...created,amountCents:6000,note:'Clarified note only'}));assert.deepEqual(state.balances,negativeWallets,'A note-only correction does not require reversing funds already spent');
    const datedMonth='2027-03';await open(datedMonth,0,10000);await mutate(datedMonth,ordinary(datedMonth,'income',10000,insta.id,datedMonth+'-20'));const dated=transfer(datedMonth,5000,insta.id,cash.id,datedMonth+'-20');await mutate(datedMonth,dated);state=await read(datedMonth);
    assert.ok([400,409].includes((await post({...edit({...dated,date:datedMonth+'-10'}),version:state.version})).status));assert.deepEqual(await read(datedMonth),state);
    state=await mutate(datedMonth,edit({...dated,date:datedMonth+'-21'}));assert.equal(state.transfers[0].date,datedMonth+'-21');
    for(const invalid of [{date:'2027-04-01'},{fromMethodId:cash.id,toMethodId:cash.id},{amountCents:0},{amountCents:-100},{toMethodId:99999}])assert.equal((await post({...edit({...dated,...invalid}),version:state.version})).status,400);
    for(const action of [edit(dated),{action:'deleteTransfer',id:dated.id,month:datedMonth}]){assert.equal((await app.treasuryPOST(req('/api/treasury',adminCookie,{...action,version:state.version}))).status,400,'Transfer edits/deletes require an explicit entity revision');for(const expectedRevision of [-1,null,'0'])assert.equal((await post({...action,version:state.version,expectedRevision})).status,400);}
    assert.deepEqual(await read(datedMonth),state);
  });

  await t.test('concurrent edits and edit/delete conflicts preserve one current result and reject stale writes',async()=>{
    const month='2027-04';await open(month,50000,10000);const created=transfer(month,5000);let state=await mutate(month,created),version=state.version;
    const edits=await Promise.all([post({...edit({...created,amountCents:6000}),version}),post({...edit({...created,amountCents:7000}),version})]);assert.deepEqual(edits.map(r=>r.status).sort(),[200,409]);
    state=await read(month);assert.equal(state.version,version+1);assert.equal(state.transfers.length,1);assert.ok([6000,7000].includes(state.transfers[0].amountCents));assert.equal(wallet(state,insta.id).closingCents,50000-state.transfers[0].amountCents);
    version=state.version;const results=await Promise.all([post({...edit({...created,amountCents:8000}),version}),post({action:'deleteTransfer',id:created.id,month,version})]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);state=await read(month);assert.equal(state.version,version+1);
    if(state.transfers.length){assert.equal(state.transfers[0].amountCents,8000);assert.equal(await trashFor(created.id),null);}else{assert.ok(await trashFor(created.id));assert.equal(wallet(state,insta.id).closingCents,50000);}
    const duplicateMonth='2027-09';await open(duplicateMonth,20000,0);const duplicate=transfer(duplicateMonth,5000);state=await mutate(duplicateMonth,duplicate);const remove={action:'deleteTransfer',id:duplicate.id,month:duplicateMonth,version:state.version,expectedRevision:state.transfers[0].revision};
    const deletes=await Promise.all([post(remove),post(remove)]);assert.deepEqual(deletes.map(r=>r.status),[200,200]);state=await read(duplicateMonth);assert.equal(state.version,remove.version+1);assert.equal(state.transfers.length,0);const archive=await trashFor(duplicate.id);assert.ok(archive);assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM trash_items WHERE source_table='treasury_transfers' AND source_id=?").bind(duplicate.id).first()).count,1);
    version=state.version;const restored=await Promise.all([restore(archive.id),restore(archive.id)]);assert.deepEqual(restored.map(r=>r.status).sort(),[200,409]);state=await read(duplicateMonth);assert.equal(state.version,version+1);assert.equal(state.transfers.length,1);assert.equal(wallet(state,insta.id).closingCents,15000);
  });

  await t.test('deletion archives for seven days, restores exactly once with current funds, and never recreates from stale create/edit requests',async()=>{
    const month='2027-05';await open(month,10000,5000);const created=transfer(month,3000);let state=await mutate(month,created),version=state.version;const sourceBefore=await sources(),deletedRevision=state.transfers[0].revision,deleteRequest={action:'deleteTransfer',id:created.id,month,version,expectedRevision:deletedRevision};
    state=await mutate(month,deleteRequest,financeCookie);assert.equal(state.version,version+1);assert.equal(state.transfers.length,0);assert.equal(wallet(state,insta.id).closingCents,10000);assert.equal(wallet(state,cash.id).closingCents,5000);assert.deepEqual(await sources(),sourceBefore);
    let archived=await trashFor(created.id);assert.ok(archived);assert.equal(JSON.parse(archived.snapshot_json).row.id,created.id);const duration=await db.prepare('SELECT (julianday(expires_at)-julianday(deleted_at))*86400 AS seconds FROM trash_items WHERE id=?').bind(archived.id).first();assert.ok(Math.abs(duration.seconds-604800)<1);assert.equal((await post(deleteRequest)).status,200);assert.deepEqual(await read(month),state);assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM trash_items WHERE source_table='treasury_transfers' AND source_id=?").bind(created.id).first()).count,1);
    const listing=await app.trashGET(req('/api/trash',adminCookie));assert.equal(listing.status,200);assert.ok((await listing.json()).items.some(item=>item.id===archived.id));
    for(const action of [created,edit({...created,amountCents:4000})])assert.ok([404,409].includes((await post({...action,version:state.version})).status));assert.deepEqual(await read(month),state);
    const spending=ordinary(month,'expense',9500,insta.id,month+'-05');await mutate(month,spending);state=await read(month);assert.equal((await restore(archived.id)).status,409);assert.deepEqual(await read(month),state);assert.ok(await trashFor(created.id));
    await mutate(month,{action:'delete',id:spending.id});state=await read(month);version=state.version;const restored=await restore(archived.id);assert.equal(restored.status,200,JSON.stringify(restored.data));state=await read(month);assert.equal(state.version,version+1);assert.equal(state.transfers.length,1);assert.equal(state.transfers[0].id,created.id);assert.ok(state.transfers[0].revision>deletedRevision);assert.equal(wallet(state,insta.id).closingCents,7000);assert.equal(wallet(state,cash.id).closingCents,8000);assert.equal(await trashFor(created.id),null);assert.equal((await restore(archived.id)).status,409);
    assert.equal((await post({...deleteRequest,version:state.version})).status,409,'A delete retry from before restore cannot delete the restored revision');
    assert.equal((await post({...edit({...created,amountCents:3500}),version})).status,409,'Restore invalidates earlier Treasury versions');assert.deepEqual(await read(month),state);
    state=await mutate(month,edit({...created,amountCents:3500}));assert.equal(state.transfers.length,1);assert.equal(wallet(state,insta.id).closingCents,6500);
  });

  await t.test('cancelled transfers can be deleted/restored without money movement and expired trash cannot resurrect a transfer',async()=>{
    const month='2027-06';const baseline=await open(month,10000,5000),cancelled=transfer(month,3000);await mutate(month,cancelled);await mutate(month,{action:'cancelTransfer',id:cancelled.id,reason:'Keep cancellation metadata'});const before=await read(month),audit=before.transfers[0];
    assert.ok([400,409].includes((await post({...edit({...cancelled,amountCents:4000}),version:before.version})).status));assert.deepEqual(await read(month),before);
    await mutate(month,{action:'deleteTransfer',id:cancelled.id});const archived=await trashFor(cancelled.id);assert.ok(archived);let state=await read(month);assert.deepEqual(state.balances,baseline.balances);assert.equal((await restore(archived.id)).status,200);state=await read(month);assert.deepEqual(state.balances,baseline.balances);assert.equal(state.transfers[0].cancelledAt,audit.cancelledAt);assert.equal(state.transfers[0].cancelledBy,audit.cancelledBy);assert.equal(state.transfers[0].cancellationReason,audit.cancellationReason);
    const expired=transfer(month,1000);await mutate(month,expired);await mutate(month,{action:'deleteTransfer',id:expired.id});const expiredArchive=await trashFor(expired.id);assert.ok(expiredArchive);assert.ok((await db.prepare('SELECT COUNT(*) AS count FROM treasury_transfer_audit WHERE transfer_id=?').bind(expired.id).first()).count>0);await db.prepare("UPDATE trash_items SET expires_at=datetime('now','-1 second') WHERE id=?").bind(expiredArchive.id).run();state=await read(month);
    assert.equal((await restore(expiredArchive.id)).status,409);await app.purgeExpiredTrash();assert.equal(await trashFor(expired.id),null);assert.deepEqual(await read(month),state);assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM treasury_transfer_audit WHERE transfer_id=?').bind(expired.id).first()).count,0);assert.ok((await db.prepare('SELECT deleted_at FROM treasury_transfer_registry WHERE id=?').bind(expired.id).first()).deleted_at,'Only the minimal replay tombstone remains after expiry');
    for(const action of [expired,edit(expired)])assert.ok([404,409].includes((await post({...action,version:state.version})).status));assert.deepEqual(await read(month),state);
  });

  await t.test('edit, archive, delete and restoration failures roll back every balance, version and trash side effect',async()=>{
    const month='2027-07';await open(month,50000,10000);const created=transfer(month,5000);await mutate(month,created);const originalError=console.error;
    const auditState=async()=>({audit:(await db.prepare('SELECT * FROM treasury_transfer_audit WHERE transfer_id=? ORDER BY id').bind(created.id).all()).results,registry:await db.prepare('SELECT * FROM treasury_transfer_registry WHERE id=?').bind(created.id).first()});
    const failWith=async(triggerName,sql,operation)=>{const state=await read(month),sourceBefore=await sources(),archiveBefore=await trashFor(created.id),auditBefore=await auditState();await db.prepare(sql).run();let response;try{console.error=()=>{};response=await operation(state);}finally{console.error=originalError;await db.prepare('DROP TRIGGER '+triggerName).run();}assert.ok([409,500].includes(response.status));assert.deepEqual(await read(month),state);assert.deepEqual(await sources(),sourceBefore);assert.deepEqual(await trashFor(created.id),archiveBefore);assert.deepEqual(await auditState(),auditBefore);};
    await failWith('reject_transfer_edit',"CREATE TRIGGER reject_transfer_edit BEFORE UPDATE ON treasury_transfers BEGIN SELECT RAISE(ABORT,'fixture edit failure'); END",state=>post({...edit({...created,amountCents:6000}),version:state.version}));
    await failWith('reject_transfer_archive',"CREATE TRIGGER reject_transfer_archive BEFORE INSERT ON trash_items WHEN NEW.source_table='treasury_transfers' BEGIN SELECT RAISE(ABORT,'fixture archive failure'); END",state=>post({action:'deleteTransfer',id:created.id,month,version:state.version}));
    await failWith('reject_transfer_delete',"CREATE TRIGGER reject_transfer_delete BEFORE DELETE ON treasury_transfers BEGIN SELECT RAISE(ABORT,'fixture delete failure'); END",state=>post({action:'deleteTransfer',id:created.id,month,version:state.version}));
    await mutate(month,{action:'deleteTransfer',id:created.id});const archived=await trashFor(created.id);await failWith('reject_transfer_restore',"CREATE TRIGGER reject_transfer_restore BEFORE INSERT ON treasury_transfers BEGIN SELECT RAISE(ABORT,'fixture restore failure'); END",()=>restore(archived.id));
    assert.equal((await restore(archived.id)).status,200);
  });

  await t.test('edit/delete and financial trash restoration enforce real roles, preview readonly and same-origin requests',async()=>{
    const month='2027-08';await open(month,50000,10000);const created=transfer(month,5000);let before=await mutate(month,created);const preview=await app.accountView(req('/api/account-view',adminCookie,{userId:2}));assert.equal(preview.status,200);const previewCookie=adminCookie+'; '+preview.headers.get('set-cookie').split(';')[0];
    for(const action of [edit({...created,amountCents:6000}),{action:'deleteTransfer',id:created.id,month}]){
      const body={...action,version:before.version};for(const cookie of [cookies['transfer-staff'],cookies['transfer-owner']])assert.equal((await post(body,cookie)).status,403);
      assert.ok([401,403].includes((await post(body,previewCookie)).status));assert.equal((await post(body,'')).status,401);assert.equal((await post(body,adminCookie,{origin:'https://other.test'})).status,403);
    }
    assert.deepEqual(await read(month),before);await mutate(month,{action:'deleteTransfer',id:created.id});const archived=await trashFor(created.id);before=await read(month);
    for(const cookie of [financeCookie,cookies['transfer-staff'],cookies['transfer-owner']])assert.equal((await restore(archived.id,cookie)).status,403);assert.ok([401,403].includes((await restore(archived.id,previewCookie)).status));assert.equal((await restore(archived.id,'')).status,401);assert.equal((await restore(archived.id,adminCookie,{origin:'https://other.test'})).status,403);
    assert.deepEqual(await read(month),before);assert.ok(await trashFor(created.id));assert.equal((await restore(archived.id)).status,200);
  });
});

test('transfer editing migration preserves historical active and cancelled transfers and initializes revisions idempotently',async t=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:"export {ensureTreasuryTransfers} from './app/lib/treasury-transfers';export {database,closeTestDatabase} from './app/lib/database';",resolveDir:process.cwd()},outfile:'work/treasury-transfer-migration-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'migration-database-cleanup',setup(b){b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeTestDatabase(){client?.close();client=null;}\n',loader:'ts'}));}}]});
  const app=await import('../work/treasury-transfer-migration-test.mjs'),db=app.database;t.after(()=>app.closeTestDatabase());
  await db.batch([
    db.prepare('CREATE TABLE treasury_months(month TEXT PRIMARY KEY,opening_cents INTEGER NOT NULL,opening_set INTEGER NOT NULL,version INTEGER NOT NULL)'),db.prepare("INSERT INTO treasury_months VALUES('2026-12',100000,1,8)"),
    db.prepare('CREATE TABLE treasury_methods(id INTEGER PRIMARY KEY,name TEXT NOT NULL)'),db.prepare("INSERT INTO treasury_methods VALUES(1,'InstaPay'),(2,'نقدي')"),
    db.prepare("CREATE TABLE treasury_transfers(id TEXT PRIMARY KEY,month TEXT NOT NULL,date TEXT NOT NULL,from_method_id INTEGER NOT NULL,to_method_id INTEGER NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),note TEXT NOT NULL DEFAULT '',reference TEXT NOT NULL DEFAULT '',author TEXT NOT NULL,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,cancelled_at TEXT,cancelled_by TEXT NOT NULL DEFAULT '',cancelled_by_user_id INTEGER,cancellation_reason TEXT NOT NULL DEFAULT '')"),
    db.prepare("INSERT INTO treasury_transfers(id,month,date,from_method_id,to_method_id,amount_cents,note,reference,author,created_by,created_at) VALUES('old-active','2026-12','2026-12-02',1,2,40000,'Original note','LEGACY-1','Original finance',9,'2026-12-02 12:00:00')"),
    db.prepare("INSERT INTO treasury_transfers(id,month,date,from_method_id,to_method_id,amount_cents,note,reference,author,created_by,created_at,cancelled_at,cancelled_by,cancelled_by_user_id,cancellation_reason) VALUES('old-cancelled','2026-12','2026-12-03',2,1,12000,'Cancelled note','LEGACY-2','Original finance',9,'2026-12-03 12:00:00','2026-12-04 12:00:00','Original admin',1,'Original reason')"),
  ]);
  const before=(await db.prepare('SELECT * FROM treasury_transfers ORDER BY id').all()).results;await app.ensureTreasuryTransfers();const after=(await db.prepare('SELECT * FROM treasury_transfers ORDER BY id').all()).results;
  for(let index=0;index<before.length;index++){for(const key of Object.keys(before[index]))assert.deepEqual(after[index][key],before[index][key]);assert.equal(after[index].revision,0);assert.equal(after[index].updated_at,'');assert.equal(after[index].updated_by,'');}
  assert.equal((await db.prepare("SELECT version FROM treasury_months WHERE month='2026-12'").first()).version,8);const registry=(await db.prepare('SELECT * FROM treasury_transfer_registry ORDER BY id').all()).results;assert.equal(registry.length,2);for(const row of registry){assert.equal(row.last_revision,0);assert.equal(row.deleted_at,null);}
  await app.ensureTreasuryTransfers();assert.deepEqual((await db.prepare('SELECT * FROM treasury_transfers ORDER BY id').all()).results,after);assert.deepEqual((await db.prepare('SELECT * FROM treasury_transfer_registry ORDER BY id').all()).results,registry);
});
