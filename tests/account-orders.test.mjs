import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';import {fileURLToPath} from 'node:url';
test('Account Manager owns work orders; only administrators can backdate them',async(t)=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-08T22:30:00Z')}); // Already December 9 in Cairo.
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 const path=new URL('../work/account-orders-test.mjs',import.meta.url);
 await build({stdin:{contents:"export * from './app/api/production/route';export {database} from './app/lib/database';export {ensureProductionDatabase} from './app/lib/production-schema';",resolveDir:process.cwd()},outfile:fileURLToPath(path),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixtures',setup(b){b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));b.onResolve({filter:/notifications$/},()=>({path:'notify',namespace:'fixture'}));b.onResolve({filter:/document-metadata$/},()=>({path:'metadata',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='auth'?"export async function getSession(){return globalThis.orderSession};export async function requirePermission(){return globalThis.orderSession?null:Response.json({}, {status:401})}":path==='metadata'?"export async function ensureDocumentMetadata(){};export async function reserveWorkOrderNumber(){return ++globalThis.orderNumber};export async function releaseDocumentSerial(){};export function releaseWorkOrderNumber(){}":"export async function notifyUsers(ids,data){globalThis.orderNotices.push({ids,data})};export async function administratorUserIds(){return [3]};export async function workflowRecipientUserIds(){throw Error('No production handoff is allowed')}"}));}}]});
 const app=await import(path.href),db=app.database;globalThis.orderNotices=[];globalThis.orderNumber=0;
 await db.batch([
 db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY)'),db.prepare('INSERT INTO auth_users VALUES(1),(2),(3),(4)'),
 db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT,agency_key TEXT)'),db.prepare("INSERT INTO clients VALUES(1,'Brand','Brand','fmg')"),
 db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY,generated_code TEXT,production_work_order_id INTEGER)'),
 db.prepare('CREATE TABLE quotation_catalog(id INTEGER PRIMARY KEY,kind TEXT,name TEXT,price REAL,inputs_json TEXT,outputs_json TEXT,applies_to TEXT,bundle_total REAL,active INTEGER,sort_order INTEGER)'),
 db.prepare("INSERT INTO quotation_catalog VALUES(1,'package','G1',40000,'[\"Camera\"]','[\"Video\"]','',NULL,1,1)")]);
 const am={userId:1,roleLabel:'Account Manager',isAdmin:false,displayName:'Hana',username:'hana'},other={...am,userId:2,displayName:'Sandy'},pm={...am,userId:4,roleLabel:'Production Manager'},admin={...am,userId:3,isAdmin:true,displayName:'Admin'};
 const call=async(body,session=am)=>{globalThis.orderSession=session;const r=await app.POST(new Request('http://test/api/production',{method:'POST',body:JSON.stringify(body)}));return {status:r.status,...await r.json()};};
 const data={documentType:'media_guide',clientId:1,bundles:[{id:'bundle',catalogId:1,name:'G1',price:40000,inputs:['Camera'],outputs:['Video'],bundleTotal:null}],addons:[],workDate:'2026-12-09',accountNote:'Brief',contentNote:'Direction',contentReferences:[]};
 await t.test('past creation is rejected before reserving a serial or sending notifications',async()=>{
  const result=await call({action:'create',data:{...data,workDate:'2026-12-08',isAdmin:true,previousWorkDate:'2026-12-08'}});
  assert.equal(result.status,403);assert.match(result.error,/administrator.*past production date/i);
  assert.equal(globalThis.orderNumber,0);assert.equal(globalThis.orderNotices.length,0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM production_work_orders').first()).count,0);
 });
 const created=await call({action:'create',data});assert.equal(created.status,200,JSON.stringify(created));const id=created.orders[0].id;assert.deepEqual(globalThis.orderNotices[0].ids,[3]);
 const resources={callTime:'11:00',options:[{id:'camera',type:'photographer',name:'Photographer',price:0,billingMode:'included'},{id:'director',type:'art_director',name:'Art lead',price:1000,billingMode:'extra'},{id:'custom',type:'custom',customLabel:'Set construction and props',name:'Test Person',price:2000,billingMode:'extra'}],productionNote:'Bring lighting'};
 assert.equal((await call({action:'complete',id,data:resources},pm)).status,403);
 assert.equal((await call({action:'complete',id,data:resources},other)).status,409);
 assert.equal((await call({action:'complete',id,data:{...resources,options:[{...resources.options[2],customLabel:''}]}})).status,400);
 let completed=await call({action:'complete',id,data:resources});assert.equal(completed.status,200,JSON.stringify(completed));assert.equal(completed.orders[0].status,'final_approved');assert.equal(completed.orders[0].draftInvoiceId,null);assert.deepEqual(completed.orders[0].productionOptions.map(o=>[o.type,o.customLabel || "",o.name]),resources.options.map(o=>[o.type,o.customLabel || "",o.name]));assert.equal(completed.orders[0].productionOptionsTotal,3000);
 const edit={...data,...resources,operationNote:'',contentNote:'New reference direction',contentReferences:['https://example.com/reference']};
 assert.equal((await call({action:'managerEdit',id,data:edit},other)).status,403);
 assert.equal((await call({action:'managerEdit',id,data:edit},pm)).status,403);
 const edited=await call({action:'managerEdit',id,data:edit});assert.equal(edited.status,200,JSON.stringify(edited));assert.equal(edited.orders[0].contentNote,edit.contentNote);assert.deepEqual(edited.orders[0].contentReferences,edit.contentReferences);
 assert.equal((await call({action:'managerEdit',id,data:edit},admin)).status,200);
 await t.test('an owner cannot bypass the restriction by editing a current order',async()=>{
  const before=await db.prepare('SELECT * FROM production_work_orders WHERE id=?').bind(id).first();
  const eventsBefore=await db.prepare('SELECT COUNT(*) AS count FROM production_work_order_events').first();
  const noticesBefore=globalThis.orderNotices.length;
  const result=await call({action:'managerEdit',id,data:{...edit,workDate:'2026-12-08',previousWorkDate:'2026-12-08'}});
  assert.equal(result.status,403);
  assert.deepEqual(await db.prepare('SELECT * FROM production_work_orders WHERE id=?').bind(id).first(),before);
  assert.deepEqual(await db.prepare('SELECT COUNT(*) AS count FROM production_work_order_events').first(),eventsBefore);
  assert.equal(globalThis.orderNotices.length,noticesBefore);
 });
 await t.test('administrators can create and change past dates',async()=>{
  const result=await call({action:'create',data:{...data,workDate:'2026-10-01'}},admin);
  assert.equal(result.status,200,JSON.stringify(result));
  assert.ok(result.orders.some(order=>order.workDate==='2026-10-01'));
  const updated=await call({action:'managerEdit',id,data:{...edit,workDate:'2026-10-02'}},admin);
  assert.equal(updated.status,200,JSON.stringify(updated));
  assert.equal(updated.orders.find(order=>order.id===id).workDate,'2026-10-02');
 });
 await t.test('old orders remain editable without allowing a different past date',async()=>{
  const result=await call({action:'managerEdit',id,data:{...edit,workDate:'2026-10-02',accountNote:'Updated existing brief'}});
  assert.equal(result.status,200,JSON.stringify(result));
  assert.equal(result.orders.find(order=>order.id===id).accountNote,'Updated existing brief');
  assert.equal((await call({action:'managerEdit',id,data:{...edit,workDate:'2026-10-03'}})).status,403);
  const future=await call({action:'managerEdit',id,data:{...edit,workDate:'2026-12-10'}});
  assert.equal(future.status,200,JSON.stringify(future));
  assert.equal(future.orders.find(order=>order.id===id).workDate,'2026-12-10');
 });
 await t.test('a manager can create future orders and complete existing past orders',async()=>{
  const result=await call({action:'create',data:{...data,workDate:'2026-12-10'}});
  assert.equal(result.status,200,JSON.stringify(result));
  const futureId=globalThis.orderNumber;
  assert.equal((await call({action:'managerEdit',id:futureId,data:{...edit,workDate:'2026-10-03'}},admin)).status,200);
  const complete=await call({action:'complete',id:futureId,data:resources});
  assert.equal(complete.status,200,JSON.stringify(complete));
  assert.equal(complete.orders.find(order=>order.id===futureId).status,'final_approved');
 });
 await t.test('Cairo daylight-saving midnight also determines the earliest allowed date',async()=>{
  t.mock.timers.setTime(new Date('2026-07-08T21:30:00Z').getTime());
  assert.equal((await call({action:'create',data:{...data,workDate:'2026-07-08'}})).status,403);
  assert.equal((await call({action:'create',data:{...data,workDate:'2026-07-09'}})).status,200);
 });
});
