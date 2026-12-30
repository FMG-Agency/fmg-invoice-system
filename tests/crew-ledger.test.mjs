import test, {before,after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,readdir} from 'node:fs/promises';

const previousEnv=Object.fromEntries(['TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','VAPID_PUBLIC_KEY','VAPID_PRIVATE_KEY'].map(key=>[key,process.env[key]]));
const closers=[];let fixtureNumber=0;
before(async()=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;delete process.env.VAPID_PUBLIC_KEY;delete process.env.VAPID_PRIVATE_KEY;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:`export {GET,POST} from './app/api/crew-ledger/route';export {POST as authenticate} from './app/api/auth/route';export {POST as accountView} from './app/api/account-view/route';export * from './app/lib/crew-ledger';export {restoreTrash} from './app/lib/trash';export {database,closeCrewFixture} from './app/lib/database';`,resolveDir:process.cwd()},outfile:'work/crew-ledger-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-crew-ledger',setup(b){
    b.onResolve({filter:/production-schema$/},()=>({path:'production',namespace:'fixture'}));
    b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='production'?'export async function ensureProductionDatabase(){}':"export async function put(){throw new Error('No uploads in ledger tests')}export async function get(){return null}export async function del(){}"}));
    b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeCrewFixture(){client?.close();client=null;}\n',loader:'ts'}));
  }}]});
});
after(()=>{for(const close of closers)close();for(const[key,value]of Object.entries(previousEnv))if(value===undefined)delete process.env[key];else process.env[key]=value;});
const actor={userId:1,displayName:'Ledger admin',username:'ledger-admin'};
const query={year:2026,month:null,crewId:null};
async function fixture(){
 const app=await import(`../work/crew-ledger-test.mjs?fixture=${++fixtureNumber}`),db=app.database;closers.push(app.closeCrewFixture);
 for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(value=>value.trim()))await db.prepare(sql).run();
 await db.batch([
  db.prepare('DROP TABLE IF EXISTS production_work_order_events'),db.prepare('DROP TABLE IF EXISTS production_work_orders'),db.prepare('DROP TABLE IF EXISTS production_crew_members'),
  db.prepare(`CREATE TABLE production_crew_members(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,category TEXT,model_group TEXT DEFAULT '',active INTEGER DEFAULT 1,deleted_at TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)`),
  db.prepare(`CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,ledger_uid TEXT UNIQUE,work_date TEXT,client_name TEXT,production_options_json TEXT DEFAULT '[]',photographer_name TEXT DEFAULT '',model_name TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP)`),
  db.prepare("INSERT INTO production_crew_members(id,name,category) VALUES(1,'Photographer One','photographer'),(2,'Model Two','model'),(3,'Camera Three','videographer')"),
  db.prepare('CREATE TABLE treasury_entries(id INTEGER PRIMARY KEY,amount_cents INTEGER)'),db.prepare('INSERT INTO treasury_entries VALUES(1,123456)'),
  db.prepare('CREATE TABLE client_ledger_history(id INTEGER PRIMARY KEY,amount_cents INTEGER)'),db.prepare('INSERT INTO client_ledger_history VALUES(1,654321)'),
 ]);
 await app.ensureCrewLedger();
 const rows=async(sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
 const order=async(id=1,options=[{id:'photo',type:'photographer',name:'Photographer One',crewMemberId:1,price:9999,billingMode:'extra'}],day='2026-12-10',uid=`order-uid-${id}`)=>db.prepare('INSERT INTO production_work_orders(id,ledger_uid,work_date,client_name,production_options_json) VALUES(?,?,?,?,?)').bind(id,uid,day,'Source client',JSON.stringify(options)).run();
 const state=async(crewId=null,month=null,year=2026)=>app.getCrewLedgerState({year,month,crewId});
 const saveAssignment=async(assignment,changes={})=>app.mutateCrewLedger(app.crewLedgerAction.parse({action:'saveAssignment',key:assignment.key,crewId:assignment.crewId||1,feeCents:50000,description:'Agreed independent fee',expectedVersion:assignment.version,expectedSourceVersion:assignment.sourceVersion,...changes}),actor);
 const movement=(changes={})=>app.crewLedgerAction.parse({action:'saveMovement',requestId:crypto.randomUUID(),crewId:1,date:'2026-12-15',kind:'payment',side:'debit',amountCents:20000,description:'Paid talent',category:'Payment',paymentMethod:'InstaPay',reference:'REF-1',assignmentKey:null,...changes});
 const unrelated=async()=>({treasury:await rows('SELECT * FROM treasury_entries'),clients:await rows('SELECT * FROM client_ledger_history')});
 return{app,db,rows,order,state,saveAssignment,movement,unrelated};
}

test('crew ledger lists linked and unresolved resources without inferring debts from customer prices',async()=>{
 const f=await fixture();await f.order(1,[{id:'photo',type:'photographer',name:'Photographer One',crewMemberId:1,price:9000,billingMode:'extra'},{id:'camera',type:'photographer',name:'Camera Three',crewMemberId:3,price:8000,billingMode:'included'},{id:'manual',type:'model',name:'Unlisted model',price:7000},{id:'mismatch',type:'model',name:'Wrong camera ID',crewMemberId:1,price:6000}]);
 const original=await f.rows('SELECT * FROM production_work_orders'),unrelated=await f.unrelated();let state=await f.state();
 assert.equal(state.assignments.length,4);assert.equal(state.assignments.filter(row=>row.crewId===null).length,2);assert.ok(state.assignments.every(row=>row.feeCents===null));assert.equal(state.entries.length,0);assert.equal(state.accounts.find(row=>row.crewId===1).unpricedCount,1);
 await f.saveAssignment(state.assignments.find(row=>row.key.endsWith(':photo')));state=await f.state(1);assert.equal(state.selected.creditCents,50000);assert.equal(state.selected.balanceCents,-50000);assert.equal(state.entries[0].reference,'WO-0001');
 const manual=(await f.state()).assignments.find(row=>row.key.endsWith(':manual'));await f.saveAssignment(manual,{crewId:2,feeCents:0});const model=await f.state(2);assert.equal(model.selected.unpricedCount,0);assert.equal(model.entries[0].creditCents,0,'Confirmed zero is different from unpriced');
 assert.deepEqual(await f.rows('SELECT * FROM production_work_orders'),original);assert.deepEqual(await f.unrelated(),unrelated);
});

test('signed payments, adjustments and openings carry forward by month without duplicating source fees',async()=>{
 const f=await fixture();await f.order(1,undefined,'2026-11-20');await f.saveAssignment((await f.state()).assignments[0],{feeCents:100000});
 const actions=[f.movement({date:'2026-10-01',kind:'opening',side:'credit',amountCents:50000}),f.movement({date:'2026-11-25',amountCents:20000}),f.movement({date:'2026-12-01',kind:'opening',side:'credit',amountCents:10000}),f.movement({amountCents:30000}),f.movement({date:'2026-12-16',kind:'adjustment',side:'credit',amountCents:-5000}),f.movement({date:'2026-12-17',amountCents:-10000})];
 for(const action of actions)await f.app.mutateCrewLedger(action,actor);
 let december=await f.state(1,12);assert.equal(december.selected.openingCents,-140000);assert.equal(december.selected.debitCents,20000);assert.equal(december.selected.creditCents,-5000);assert.equal(december.selected.balanceCents,-115000);assert.deepEqual(december.entries.map(row=>row.balanceCents),[-140000,-110000,-105000,-115000]);assert.equal(december.entries[0].isOpening,true);assert.equal(december.entries.filter(row=>!row.isOpening).reduce((sum,row)=>sum+row.debitCents-row.creditCents,december.selected.openingCents),december.selected.balanceCents,'Current-period opening rows are excluded from activity totals and never added twice');
 const annual=await f.state(1);assert.equal(annual.selected.openingCents,-60000);assert.equal(annual.selected.debitCents,40000);assert.equal(annual.selected.creditCents,95000);assert.equal(annual.selected.balanceCents,-115000);
 const january=await f.state(1,1,2027);assert.equal(january.selected.openingCents,-115000);assert.equal(january.entries.length,0);
 const positive=await f.app.mutateCrewLedger(f.movement({date:'2026-12-20',amountCents:200000}),actor);assert.equal(positive,undefined);december=await f.state(1,12);assert.equal(december.selected.balanceCents,85000);
});

test('movement create retries, concurrent edits and deletes are guarded and never change external ledgers',async()=>{
 const f=await fixture();const unrelated=await f.unrelated(),action=f.movement();await Promise.all([f.app.mutateCrewLedger(action,actor),f.app.mutateCrewLedger(action,actor)]);assert.equal((await f.rows('SELECT * FROM crew_ledger_movements')).length,1);
 await assert.rejects(()=>f.app.mutateCrewLedger({...action,amountCents:10},actor),error=>error.status===409);
 let entry=(await f.state(1)).entries[0];const edits=[f.movement({id:entry.id,expectedVersion:entry.version,amountCents:-20000}),f.movement({id:entry.id,expectedVersion:entry.version,amountCents:40000})];const results=await Promise.allSettled(edits.map(value=>f.app.mutateCrewLedger(value,actor)));assert.equal(results.filter(row=>row.status==='fulfilled').length,1);assert.equal(results.filter(row=>row.status==='rejected'&&row.reason.status===409).length,1);
 entry=(await f.state(1)).entries[0];await assert.rejects(()=>f.app.mutateCrewLedger(f.movement({id:entry.id,expectedVersion:entry.version,crewId:2}),actor),error=>error.status===409);
 await f.app.mutateCrewLedger({action:'deleteMovement',id:entry.id,expectedVersion:entry.version},actor);assert.equal((await f.state(1)).entries.length,0);assert.equal((await f.rows("SELECT * FROM trash_items WHERE source_table='crew_ledger_movements'")).length,1);
 await f.app.mutateCrewLedger(action,actor);assert.equal((await f.state(1)).entries.length,0,'A delayed successful-create retry cannot resurrect a deleted movement');assert.deepEqual(await f.unrelated(),unrelated);
 const trash=(await f.rows("SELECT * FROM trash_items WHERE source_table='crew_ledger_movements'"))[0];await f.app.restoreTrash(trash.id,actor);const restored=(await f.state(1)).entries[0];assert.equal(restored.amountCents,entry.amountCents);assert.equal(restored.crewId,1);assert.equal(restored.version,entry.version+1);await assert.rejects(()=>f.app.mutateCrewLedger(f.movement({id:restored.id,expectedVersion:entry.version,amountCents:1}),actor),error=>error.status===409,'A pre-delete edit cannot modify a restored movement');await f.app.mutateCrewLedger(action,actor);assert.equal((await f.state(1)).entries.length,1,'Restoration and delayed retries cannot double-post the recovered movement');assert.deepEqual(await f.unrelated(),unrelated);
});

test('work-order deletion, restoration and serial reuse preserve payment history without carrying old liabilities',async()=>{
 const f=await fixture();await f.order();const assignment=(await f.state()).assignments[0];await f.saveAssignment(assignment);await f.app.mutateCrewLedger(f.movement({assignmentKey:assignment.key}),actor);const oldOrder=(await f.rows('SELECT * FROM production_work_orders'))[0];
 await f.db.prepare('DELETE FROM production_work_orders WHERE id=1').run();let state=await f.state(1);assert.equal(state.selected.creditCents,0);assert.equal(state.selected.debitCents,20000);assert.equal(state.assignments[0].sourceActive,false);assert.equal(state.entries[0].orderCode,'WO-0001');assert.equal(state.entries[0].orderId,null);
 await f.order(1,undefined,'2026-12-10','replacement-order');state=await f.state(1);assert.equal(state.assignments.length,2);assert.equal(state.assignments.filter(row=>row.sourceActive)[0].feeCents,null);assert.equal(state.entries[0].sourceActive,false);assert.equal(state.selected.balanceCents,20000);
 await f.db.prepare('DELETE FROM production_work_orders WHERE id=1').run();await f.db.prepare('INSERT INTO production_work_orders(id,ledger_uid,work_date,client_name,production_options_json,photographer_name,model_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(...Object.values(oldOrder)).run();state=await f.state(1);assert.equal(state.assignments.length,1);assert.equal(state.selected.creditCents,50000);assert.equal(state.selected.balanceCents,-30000);assert.equal(state.entries.filter(row=>row.source==='work_order').length,1);assert.equal(state.entries.find(row=>row.source==='manual').sourceActive,true);
});

test('changed work-order people require a new fee confirmation and stale source edits are rejected',async()=>{
 const f=await fixture();await f.order();let assignment=(await f.state()).assignments[0];await f.saveAssignment(assignment);assignment=(await f.state()).assignments[0];await f.app.mutateCrewLedger(f.movement({assignmentKey:assignment.key}),actor);
 await f.db.prepare('UPDATE production_work_orders SET production_options_json=? WHERE id=1').bind(JSON.stringify([{id:'photo',type:'photographer',name:'Camera Three',crewMemberId:3,price:9999,billingMode:'extra'}])).run();
 let state=await f.state();const changed=state.assignments[0];assert.equal(changed.crewId,3);assert.equal(changed.feeCents,null);assert.equal(state.accounts.find(row=>row.crewId===1).creditCents,0);await assert.rejects(()=>f.saveAssignment(assignment),error=>error.status===409);
 const formerBefore=(await f.state(1)).assignments[0];assert.equal(formerBefore.sourceActive,false);assert.equal(formerBefore.feeCents,50000);assert.equal(formerBefore.resourceName,'Photographer One');assert.notEqual(formerBefore.key,changed.key);assert.equal((await f.state(1)).entries[0].sourceActive,false);assert.equal((await f.rows('SELECT * FROM crew_ledger_assignment_history')).length,0,'Reads expose displaced agreements without financial writes');
 await f.saveAssignment(changed,{crewId:3,feeCents:70000});assert.equal((await f.state(3)).selected.creditCents,70000);
 assert.deepEqual((await f.state(1)).assignments,[formerBefore],'Confirming a new person preserves the old agreement under its stable history key');assert.equal((await f.state(1)).selected.balanceCents,20000);assert.equal((await f.state(1)).entries[0].sourceActive,false);assert.equal((await f.state(1)).entries[0].assignmentKey,assignment.key,'Payments retain their base source reference');assert.equal((await f.rows('SELECT * FROM crew_ledger_assignment_history')).length,1);
 await assert.rejects(()=>f.saveAssignment(changed,{crewId:3,feeCents:70000}),error=>error.status===409);await f.saveAssignment((await f.state(3)).assignments.find(row=>row.sourceActive),{crewId:3,feeCents:70000,description:'Current fee description'});assert.equal((await f.rows('SELECT * FROM crew_ledger_assignment_history')).length,1,'Retry and same-person fee edits must not create extra historical snapshots');
 const current=(await f.state()).assignments[0],batch=f.db.batch;let changedDuringWrite=false;f.db.batch=async statements=>{if(!changedDuringWrite&&statements.some(row=>row.sql.includes('INSERT INTO crew_ledger_assignments'))){changedDuringWrite=true;await f.db.prepare("UPDATE production_work_orders SET work_date='2026-12-11' WHERE id=1").run();}return batch.call(f.db,statements);};
 try{await assert.rejects(()=>f.saveAssignment(current,{crewId:3,feeCents:80000}),error=>error.status===409);}finally{f.db.batch=batch;}assert.equal((await f.state(3)).selected.creditCents,70000);
});

test('manual directory relinking preserves superseded agreements and leaves old payment allocations inactive',async()=>{
 const f=await fixture();await f.order(1,[{id:'manual',type:'photographer',name:'Freelance camera',price:9000}]);await f.saveAssignment((await f.state()).assignments[0],{crewId:1});const previous=(await f.state(1)).assignments[0];await f.app.mutateCrewLedger(f.movement({assignmentKey:previous.key}),actor);
 await f.saveAssignment(previous,{crewId:3,feeCents:80000});let oldAccount=await f.state(1),newAccount=await f.state(3);assert.equal(oldAccount.assignments.length,1);assert.equal(oldAccount.assignments[0].sourceActive,false);assert.equal(oldAccount.assignments[0].feeCents,50000);assert.equal(oldAccount.assignments[0].crewId,1);assert.notEqual(oldAccount.assignments[0].key,previous.key);assert.equal(oldAccount.selected.creditCents,0);assert.equal(oldAccount.selected.balanceCents,20000);assert.equal(oldAccount.entries[0].sourceActive,false);assert.equal(oldAccount.entries[0].orderId,null);assert.equal(oldAccount.entries[0].assignmentKey,previous.key);assert.equal(newAccount.selected.creditCents,80000);assert.equal(newAccount.assignments[0].key,previous.key);
 const history=await f.rows('SELECT * FROM crew_ledger_assignment_history');assert.equal(history.length,1);assert.equal(JSON.parse(history[0].snapshot_json).crew_id,1);await assert.rejects(()=>f.saveAssignment(previous,{crewId:3,feeCents:80000}),error=>error.status===409);
 await f.saveAssignment(newAccount.assignments[0],{crewId:3,feeCents:85000});assert.deepEqual(await f.rows('SELECT * FROM crew_ledger_assignment_history'),history);oldAccount=await f.state(1);assert.equal(oldAccount.entries[0].sourceActive,false);assert.equal(oldAccount.selected.creditCents,0);newAccount=await f.state(3);assert.equal(newAccount.selected.creditCents,85000);assert.equal(newAccount.assignments.filter(row=>row.sourceActive).length,1);
});

test('archived and removed crew keep their account identity and committed financial records',async()=>{
 const f=await fixture();await f.order();await f.saveAssignment((await f.state()).assignments[0]);await f.app.mutateCrewLedger(f.movement(),actor);
 await f.db.prepare("UPDATE production_crew_members SET deleted_at=CURRENT_TIMESTAMP,active=0 WHERE id=1").run();let state=await f.state(1);assert.equal(state.selected.archived,true);assert.equal(state.selected.balanceCents,-30000);
 await f.db.prepare('DELETE FROM production_crew_members WHERE id=1').run();state=await f.state(1);assert.equal(state.selected.name,'Photographer One');assert.equal(state.selected.archived,true);assert.equal(state.selected.creditCents,50000);assert.equal(state.entries.length,2);
});

test('manual-name payment allocations reject concurrent reassignment and cannot cross talent accounts',async()=>{
 const f=await fixture();await f.order(1,[{id:'manual-camera',type:'photographer',name:'Freelance camera',price:8000}]);let assignment=(await f.state()).assignments[0];await f.saveAssignment(assignment,{crewId:1});assignment=(await f.state()).assignments[0];
 await assert.rejects(()=>f.app.mutateCrewLedger(f.movement({crewId:3,assignmentKey:assignment.key}),actor),error=>error.status===409);
 const batch=f.db.batch;let reassigned=false;f.db.batch=async statements=>{if(!reassigned&&statements.some(row=>row.sql.includes('INSERT OR IGNORE INTO crew_ledger_requests'))){reassigned=true;await f.db.prepare('UPDATE crew_ledger_assignments SET crew_id=3,version=version+1 WHERE key=?').bind(assignment.key).run();}return batch.call(f.db,statements);};
 try{await assert.rejects(()=>f.app.mutateCrewLedger(f.movement({assignmentKey:assignment.key}),actor),error=>error.status===409);}finally{f.db.batch=batch;}
 assert.equal((await f.rows('SELECT * FROM crew_ledger_movements')).length,0);assert.equal((await f.rows('SELECT * FROM crew_ledger_requests')).length,0,'Failed allocation rolls its receipt back');
});

test('unknown directory IDs require explicit matching and changed manual names cannot inherit confirmed fees',async()=>{
 const f=await fixture();await f.order(1,[{id:'unknown',type:'photographer',name:'Legacy name',crewMemberId:999,price:6000}]);let assignment=(await f.state()).assignments[0];assert.equal(assignment.crewId,null);await f.saveAssignment(assignment,{crewId:1});assert.equal((await f.state(1)).selected.creditCents,50000);
 await f.db.prepare('UPDATE production_work_orders SET production_options_json=? WHERE id=1').bind(JSON.stringify([{id:'unknown',type:'photographer',name:'Different person',crewMemberId:999,price:6000}])).run();assignment=(await f.state()).assignments[0];assert.equal(assignment.crewId,null);assert.equal(assignment.feeCents,null);assert.equal((await f.state(1)).selected.creditCents,0);const former=(await f.state(1)).assignments[0];assert.equal(former.sourceActive,false);assert.equal(former.resourceName,'Legacy name');await f.saveAssignment(assignment,{crewId:1,feeCents:60000});const revised=await f.state(1);assert.equal(revised.assignments.length,2);assert.deepEqual(revised.assignments.find(row=>!row.sourceActive),former);assert.equal(revised.selected.creditCents,60000);assert.equal((await f.rows('SELECT * FROM crew_ledger_assignment_history')).length,1,'A changed manual source name archives its agreement even when matched to the same directory account');
});

test('real authentication enforces Finance-only internal access, preview read-only, origin and validation',async()=>{
 const f=await fixture();const req=(body,cookie='',origin)=>new Request('https://fixture.test/api/crew-ledger?year=2026',{method:body===undefined?'GET':'POST',headers:{cookie,'content-type':'application/json',...(origin?{origin}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal((await f.app.GET(req())).status,401);assert.equal((await f.app.POST(req(f.movement()))).status,401);
 const password='CrewLedgerFixture123';const setup=await f.app.authenticate(new Request('https://fixture.test/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'setup',username:'crew-admin',password})}));assert.equal(setup.status,201,await setup.clone().text());const adminCookie=setup.headers.get('set-cookie').split(';')[0];
 const credentials=await f.db.prepare('SELECT password_hash,password_salt,password_iterations FROM auth_users WHERE id=1').first();
 await f.db.prepare("INSERT INTO clients(id,name,company_name,owner_name,phone,email,address,notes) VALUES(1,'Client','Client','','','','','')").run();
 for(const[id,name,role,clientId,permissions]of[[2,'crew-finance','Finance',null,['finance']],[3,'crew-staff','Account Manager',null,['production']],[4,'crew-client','Client Owner',1,['client_portal']]])await f.db.prepare('INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,active,permissions_json,client_id) VALUES(?,?,?,?,?,?,?,0,1,?,?)').bind(id,name,name,role,credentials.password_hash,credentials.password_salt,credentials.password_iterations,JSON.stringify(permissions),clientId).run();
 const cookies={};for(const name of ['crew-finance','crew-staff','crew-client']){const response=await f.app.authenticate(new Request('https://fixture.test/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'login',username:name,password,accountType:name==='crew-client'?'client':'team'})}));assert.equal(response.status,200,await response.clone().text());cookies[name]=response.headers.get('set-cookie').split(';')[0];}
 for(const name of ['crew-staff','crew-client']){assert.equal((await f.app.GET(req(undefined,cookies[name]))).status,403);assert.equal((await f.app.POST(req(f.movement(),cookies[name]))).status,403);}
 assert.equal((await f.app.GET(req(undefined,cookies['crew-finance']))).status,200);assert.equal((await f.app.POST(req(f.movement(),cookies['crew-finance'],'https://evil.invalid'))).status,403);
 const preview=await f.app.accountView(new Request('https://fixture.test/api/account-view',{method:'POST',headers:{cookie:adminCookie,'content-type':'application/json'},body:JSON.stringify({userId:2})}));assert.equal(preview.status,200);const previewCookie=adminCookie+'; '+preview.headers.get('set-cookie').split(';')[0];const previewGet=await f.app.GET(req(undefined,previewCookie));assert.equal(previewGet.status,200);assert.equal((await previewGet.json()).canManage,false);assert.ok([401,403].includes((await f.app.POST(req(f.movement(),previewCookie))).status));
 for(const change of [{amountCents:0},{amountCents:1.1},{amountCents:100000000001},{date:'2026-02-30'},{description:''}])assert.equal((await f.app.POST(req({...f.movement(),...change},adminCookie))).status,400);
 assert.equal((await f.app.POST(req(f.movement(),adminCookie,'https://fixture.test'))).status,200);assert.equal((await f.rows('SELECT * FROM crew_ledger_movements')).length,1);
});
