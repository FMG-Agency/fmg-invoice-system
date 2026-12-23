import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

test('Treasury preserves legacy opening totals and atomically reconciles balances for every payment method',async()=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 await mkdir('work',{recursive:true});
 await build({stdin:{contents:"export * from './app/api/treasury/route';export {database} from './app/lib/database';export {calculateTreasuryBalances} from './app/lib/treasury';",resolveDir:process.cwd()},outfile:'work/treasury-balances-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'auth',setup(b){b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export async function getSession(){return globalThis.balanceSession}export async function requirePermission(){const s=globalThis.balanceSession;return !s?Response.json({}, {status:401}):(!s.isAdmin&&!s.permissions.includes('finance'))?Response.json({}, {status:403}):null}"}));}}]});
 const app=await import('../work/treasury-balances-test.mjs'),db=app.database;
 await db.batch([
  db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),db.prepare("INSERT INTO clients VALUES(1,'Balance fixture','Balance fixture')"),
  db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY)'),db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,client_id INTEGER)'),
  db.prepare('CREATE TABLE treasury_months(month TEXT PRIMARY KEY,opening_cents INTEGER NOT NULL DEFAULT 0,opening_set INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 0)'),
  db.prepare("INSERT INTO treasury_months VALUES('2026-12',120000,1,7)"),
 ]);
 const admin={userId:1,username:'admin',displayName:'Admin',isAdmin:true,permissions:[],clientId:null};globalThis.balanceSession=admin;
 const get=async(month='2026-12')=>{const r=await app.GET(new Request('http://fixture/api/treasury?month='+month));assert.equal(r.status,200);return r.json();};
 const post=async(body,headers={})=>{const r=await app.POST(new Request('http://fixture/api/treasury',{method:'POST',headers,body:JSON.stringify({month:'2026-12',...body})}));return {status:r.status,data:await r.json()};};
 const ok=async body=>{const r=await post(body);assert.equal(r.status,200,JSON.stringify(r.data));return r.data;};
 const reconciles=state=>{
  assert.deepEqual(state.balances.map(b=>b.methodId),[...state.methods.map(m=>m.id),null]);
  for(const field of ['openingCents','incomeCents','expenseCents','closingCents'])assert.equal(state.balances.reduce((sum,b)=>sum+b[field],0),state[field],field);
  for(const b of state.balances)assert.equal(b.closingCents,b.openingCents+b.incomeCents-b.expenseCents);
 };
 let state=await get();reconciles(state);
 assert.equal(state.version,7);assert.equal(state.openingCents,120000);assert.equal(state.balances.find(b=>b.methodId===null).openingCents,120000,'Legacy opening is explicitly unallocated, never guessed as cash');
 assert.ok(state.balances.filter(b=>b.methodId!==null).every(b=>b.openingCents===0));
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM treasury_opening_balances').first()).n,0);
 assert.equal(state.previousBalances,null);
 const cash=state.methods.find(m=>m.name==='نقدي').id,insta=state.methods.find(m=>m.name==='InstaPay').id,bank=state.methods.find(m=>m.name==='تحويل بنكي').id;
 const income=state.categories.find(c=>c.kind==='income').id,expense=state.categories.find(c=>c.kind==='expense').id;
 const incoming={action:'save',id:crypto.randomUUID(),editing:false,date:'2026-12-02',kind:'income',categoryId:income,subcategoryId:state.subcategories.find(s=>s.categoryId===income).id,methodId:insta,amountCents:5000,description:'Fixture income',clientId:1,workOrderId:null};
 state=await ok({...incoming,version:state.version});reconciles(state);
 const entriesBefore=(await db.prepare('SELECT * FROM treasury_entries').all()).results,receiptsBefore=(await db.prepare('SELECT * FROM client_financial_transactions').all()).results;
 const allocation=[{methodId:cash,amountCents:80000},{methodId:insta,amountCents:40000}];
 state=await ok({action:'opening',version:state.version,amountCents:120000,balances:allocation});reconciles(state);
 assert.equal(state.balances.find(b=>b.methodId===cash).closingCents,80000);assert.equal(state.balances.find(b=>b.methodId===insta).closingCents,45000);
 assert.equal(state.balances.find(b=>b.methodId===null).openingCents,0);
 assert.deepEqual((await db.prepare('SELECT * FROM treasury_entries').all()).results,entriesBefore,'Allocating opening never edits cash movements');
 assert.deepEqual((await db.prepare('SELECT * FROM client_financial_transactions').all()).results,receiptsBefore,'Allocating opening never posts or edits client credits');
 const beforeInvalid=JSON.stringify(state);
 for(const balances of [
  [{methodId:cash,amountCents:119999}],
  [{methodId:cash,amountCents:60000},{methodId:cash,amountCents:60000}],
  [{methodId:null,amountCents:60000},{methodId:null,amountCents:60000}],
  [{methodId:999999,amountCents:120000}],
  [{methodId:cash,amountCents:120000.1}],
  [{methodId:cash,amountCents:100_000_000_001},{methodId:insta,amountCents:-99_999_880_001}],
 ])assert.equal((await post({action:'opening',version:state.version,amountCents:120000,balances})).status,400);
 assert.equal(JSON.stringify(await get()),beforeInvalid,'Invalid allocations cannot partially update the opening total or version');
 assert.equal((await post({action:'opening',version:state.version,amountCents:130000})).status,400,'Old amount-only clients cannot silently alter an allocated opening');
 assert.equal((await post({action:'opening',version:state.version-1,amountCents:130000})).status,409);
 state=await ok({action:'opening',version:state.version,amountCents:120000});
 assert.equal(state.balances.find(b=>b.methodId===cash).openingCents,80000,'Unchanged legacy amount-only requests preserve allocation rows');
 const sameVersion=state.version;
 const parallel=await Promise.all([post({action:'opening',version:sameVersion,amountCents:120000,balances:allocation}),post({action:'opening',version:sameVersion,amountCents:120000,balances:allocation})]);
 assert.deepEqual(parallel.map(r=>r.status).sort(),[200,409]);state=await get();reconciles(state);

 // Unallocated residuals and signed balances are explicit, not silently assigned elsewhere.
 state=await ok({action:'opening',version:state.version,amountCents:120000,balances:[{methodId:cash,amountCents:-2000},{methodId:insta,amountCents:121000},{methodId:null,amountCents:1000}]});
 reconciles(state);assert.equal(state.balances.find(b=>b.methodId===cash).openingCents,-2000);assert.equal(state.balances.find(b=>b.methodId===null).openingCents,1000);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM treasury_opening_balances WHERE method_id IS NULL').first()).n,0,'Residual is derived, not stored with an invalid method');
 state=await ok({action:'opening',version:state.version,amountCents:120000,balances:allocation});
 const jan=await get('2027-01');assert.equal(jan.openingSet,false);assert.equal(jan.previousClosingCents,125000);assert.deepEqual(jan.previousBalances,state.balances);
 const carry=jan.previousBalances.map(balance=>({methodId:balance.methodId,amountCents:balance.closingCents}));
 const carried=await ok({action:'opening',month:'2027-01',version:0,amountCents:125000,balances:carry});reconciles(carried);
 assert.equal(carried.balances.find(b=>b.methodId===insta).openingCents,45000);assert.equal(carried.balances.find(b=>b.methodId===cash).openingCents,80000);
 assert.equal((await get('2027-02')).previousClosingCents,125000,'Month and year boundary carry is explicit and reconciles');

 state=await ok({...incoming,editing:true,methodId:bank,version:state.version});reconciles(state);
 assert.equal(state.balances.find(b=>b.methodId===insta).incomeCents,0);assert.equal(state.balances.find(b=>b.methodId===bank).incomeCents,5000);
 assert.equal((await db.prepare('SELECT payment_method FROM client_financial_transactions WHERE source_key=?').bind('treasury-payment:'+incoming.id).first()).payment_method,'تحويل بنكي');
 const outgoing={...incoming,id:crypto.randomUUID(),kind:'expense',categoryId:expense,subcategoryId:state.subcategories.find(s=>s.categoryId===expense).id,methodId:bank,amountCents:3000,clientId:null};
 state=await ok({...outgoing,version:state.version});reconciles(state);assert.equal(state.balances.find(b=>b.methodId===bank).closingCents,2000);
 state=await ok({action:'delete',id:incoming.id,version:state.version});reconciles(state);assert.equal(state.balances.find(b=>b.methodId===bank).closingCents,-3000);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM client_financial_transactions WHERE source_key=?').bind('treasury-payment:'+incoming.id).first()).n,0);
 const updatedJan=await get('2027-01');assert.equal(updatedJan.previousClosingCents,117000);assert.equal(updatedJan.openingCents,125000,'Later prior-month edits do not silently overwrite an already saved opening');
 state=await ok({action:'delete',id:outgoing.id,version:state.version});reconciles(state);
 state=await ok({action:'method',name:'Fixture card'});reconciles(state);assert.equal(state.balances.find(b=>b.methodName==='Fixture card').closingCents,0,'New methods appear without guessing an opening balance');

 // Zero is a valid explicit opening. Errors anywhere in the batch roll back both tables.
 const negativeMonth=await ok({action:'opening',month:'2027-03',version:0,amountCents:-500,balances:[{methodId:cash,amountCents:-500}]});reconciles(negativeMonth);
 const zeroMonth=await ok({action:'opening',month:'2027-04',version:0,amountCents:0,balances:[]});reconciles(zeroMonth);assert.equal(zeroMonth.openingSet,true);
 const beforeFailure=JSON.stringify(state);
 await db.prepare(`CREATE TRIGGER fixture_reject_allocation BEFORE INSERT ON treasury_opening_balances WHEN NEW.amount_cents=777 BEGIN SELECT RAISE(ABORT,'fixture allocation failure');END`).run();
 const originalError=console.error;let failed;try{console.error=()=>{};failed=await post({action:'opening',version:state.version,amountCents:777,balances:[{methodId:cash,amountCents:777}]});}finally{console.error=originalError;}
 assert.equal(failed.status,500);assert.equal(JSON.stringify(await get()),beforeFailure,'Opening and existing allocations survive a failed allocation insert');
 await db.prepare('DROP TRIGGER fixture_reject_allocation').run();
 globalThis.balanceSession={...admin,preview:true};assert.equal((await post({action:'opening',version:state.version,amountCents:0,balances:[]})).status,403);globalThis.balanceSession=admin;
 assert.equal((await post({action:'opening',version:state.version,amountCents:0,balances:[]},{origin:'https://other.invalid'})).status,403);
 assert.equal(JSON.stringify(await get()),beforeFailure);
});
