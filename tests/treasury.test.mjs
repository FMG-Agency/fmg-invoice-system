import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile} from 'node:fs/promises';
test('Treasury isolates months, validates money and links, and recalculates chronological balances atomically',async()=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 await mkdir('work',{recursive:true});
 await build({stdin:{contents:"export * from './app/api/treasury/route';export {database} from './app/lib/database';",resolveDir:process.cwd()},outfile:'work/treasury-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'auth',setup(b){b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export async function getSession(){return globalThis.treasurySession}export async function requirePermission(){const s=globalThis.treasurySession;return !s?Response.json({}, {status:401}):(!s.isAdmin&&!s.permissions.includes('finance'))?Response.json({}, {status:403}):null}`}));}}]});
 const app=await import('../work/treasury-test.mjs');const db=app.database;
 await db.batch([db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),db.prepare("INSERT INTO clients VALUES(1,'Fixture','Fixture'),(2,'Other','Other')"),db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY)'),db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,client_id INTEGER)'),db.prepare('INSERT INTO production_work_orders VALUES(1,1)')]);
 const admin={userId:1,username:'admin',displayName:'Admin',isAdmin:true,permissions:[],clientId:null};globalThis.treasurySession=null;
 const get=async(month='2026-12')=>{const r=await app.GET(new Request('http://test/api/treasury?month='+month));return {status:r.status,data:await r.json()};};
 const post=async body=>{const r=await app.POST(new Request('http://test/api/treasury',{method:'POST',body:JSON.stringify({month:'2026-12',...body})}));return {status:r.status,data:await r.json()};};
 assert.equal((await get()).status,401);assert.equal((await post({action:'opening',version:0,amountCents:0})).status,401);globalThis.treasurySession={...admin,isAdmin:false,permissions:['clients']};assert.equal((await get()).status,403);assert.equal((await post({action:'opening',version:0,amountCents:0})).status,403);globalThis.treasurySession={...admin,clientId:1};assert.equal((await get()).status,403);assert.equal((await post({action:'opening',version:0,amountCents:0})).status,403);globalThis.treasurySession=admin;
 let s=(await get()).data;assert.equal(s.entries.length,0);assert.equal(s.openingSet,false);assert.equal(s.closingCents,0);assert.equal((await get('2026-13')).status,400);
 const income=s.categories.find(c=>c.kind==='income').id,expense=s.categories.find(c=>c.kind==='expense').id,method=s.methods[0].id;
 const incomeSub=s.subcategories.find(c=>c.categoryId===income).id,expenseSub=s.subcategories.find(c=>c.categoryId===expense).id;
 const entry={action:'save',id:crypto.randomUUID(),editing:false,date:'2026-12-10',kind:'income',categoryId:income,subcategoryId:incomeSub,methodId:method,amountCents:10001,description:'Deposit',party:'',reference:'IP-1',clientId:1,workOrderId:1};
 assert.equal((await post({...entry,version:0})).status,409,'Opening must be explicit');
 s=(await post({action:'opening',version:0,amountCents:100000})).data;assert.equal(s.closingCents,100000);
 assert.equal((await post({...entry,version:s.version,amountCents:1.1})).status,400);assert.equal((await post({...entry,version:s.version,amountCents:0})).status,400);
 assert.equal((await post({...entry,version:s.version,date:'2026-11-30'})).status,400);assert.equal((await post({...entry,version:s.version,date:'2026-12-32'})).status,400);assert.equal((await post({...entry,version:s.version,categoryId:expense})).status,400);assert.equal((await post({...entry,version:s.version,clientId:2})).status,400);
 assert.equal((await post({...entry,version:s.version,subcategoryId:expenseSub})).status,400,'Cannot use another parent’s subcategory');
 assert.equal((await post({...entry,version:s.version,subcategoryId:undefined})).status,400,'Subcategory is required');
 assert.equal((await post({...entry,version:s.version,postToClientAccount:'yes'})).status,400,'The client-account link must be a boolean');
 const parallel=await Promise.all([post({...entry,version:s.version}),post({...entry,version:s.version})]);assert.deepEqual(parallel.map(r=>r.status).sort(),[200,409]);s=(await get()).data;assert.equal(s.entries.length,1);assert.equal(s.closingCents,110001);
 const receiptRows=async id=>(await db.prepare('SELECT * FROM client_financial_transactions WHERE source_key=? ORDER BY id').bind('treasury-payment:'+id).all()).results;
 const firstReceipts=await receiptRows(entry.id);assert.equal(firstReceipts.length,1,'Concurrent submits create exactly one ledger receipt');
 assert.equal(firstReceipts[0].client_id,1);assert.equal(firstReceipts[0].type,'payment');assert.equal(firstReceipts[0].amount,100.01);assert.equal(firstReceipts[0].currency,'EGP');assert.equal(firstReceipts[0].document_id,null);assert.equal(firstReceipts[0].transaction_date,entry.date);assert.equal(firstReceipts[0].payment_method,s.methods.find(m=>m.id===method).name);assert.equal(firstReceipts[0].reference,entry.reference);assert.equal(firstReceipts[0].notes,entry.description);assert.ok(s.entries[0].postToClientAccount);
 const earlier={...entry,id:crypto.randomUUID(),kind:'expense',categoryId:expense,subcategoryId:expenseSub,date:'2026-12-02',description:'Location',amountCents:25000};s=(await post({...earlier,version:s.version})).data;assert.equal(s.entries[0].id,earlier.id);assert.deepEqual(s.entries.map(e=>e.balanceCents),[75000,85001]);
 assert.deepEqual(await receiptRows(earlier.id),[],'Client-linked expenses never become client receipts');
 s=(await post({...earlier,editing:true,date:'2026-12-11',amountCents:20000,version:s.version})).data;assert.deepEqual(s.entries.map(e=>e.balanceCents),[110001,90001]);
 s=(await post({action:'delete',id:earlier.id,version:s.version})).data;assert.equal(s.closingCents,110001);
 s=(await post({action:'opening',amountCents:0,version:s.version})).data;assert.equal(s.closingCents,10001);
 const january=(await get('2027-01')).data;assert.equal(january.previousMonth,'2026-12');assert.equal(january.previousClosingCents,10001);assert.equal(january.openingSet,false);assert.equal(january.entries.length,0);
 const cat=await post({action:'category',kind:'expense',name:'Travel'});assert.equal(cat.status,200);const duplicate=await post({action:'category',kind:'expense',name:'Travel'});assert.equal(duplicate.data.categories.filter(c=>c.name==='Travel').length,1);assert.equal((await post({action:'method',name:'Card'})).status,200);
 const parentA=cat.data.categories.find(c=>c.name==='Travel').id;
 const parentB=(await post({action:'category',kind:'expense',name:'Shoot'})).data.categories.find(c=>c.name==='Shoot').id;
 const addChild=async(categoryId,kind='expense')=>post({action:'subcategory',kind,categoryId,name:'Transport'});
 assert.equal((await addChild(parentA,'income')).status,400);
 assert.equal((await addChild(999999)).status,400);
 assert.equal((await addChild(parentA)).status,200);
 assert.equal((await addChild(parentA)).data.subcategories.filter(c=>c.categoryId===parentA&&c.name==='Transport').length,1);
 const two=(await addChild(parentB)).data;
 assert.equal(two.subcategories.filter(c=>c.name==='Transport').length,2,'Same child name can exist under different parents');
 const childA=two.subcategories.find(c=>c.categoryId===parentA).id;
 const childB=two.subcategories.find(c=>c.categoryId===parentB).id;
 s=(await get()).data;
 let res=await post({...earlier,id:crypto.randomUUID(),categoryId:parentA,subcategoryId:childA,version:s.version});assert.equal(res.status,200);s=res.data;
 const saved=s.entries.find(e=>e.categoryId===parentA);assert.equal(saved.subcategoryName,'Transport');
 assert.equal((await post({...earlier,id:saved.id,editing:true,categoryId:parentB,subcategoryId:childA,version:s.version})).status,400);
 res=await post({...earlier,id:saved.id,editing:true,categoryId:parentB,subcategoryId:childB,version:s.version});assert.equal(res.status,200);assert.equal(res.data.entries.find(e=>e.id===saved.id).categoryId,parentB);
 assert.equal(res.data.closingCents,s.closingCents,'Changing classification must not change money');
 globalThis.treasurySession={...admin,preview:true};assert.equal((await post({action:'opening',version:s.version,amountCents:100})).status,403);globalThis.treasurySession=admin;
 const before=(await get()).data;assert.equal((await post({action:'opening',version:0,amountCents:999})).status,409);assert.equal((await get()).data.closingCents,before.closingCents);
 const feb=(await post({action:'opening',month:'2028-02',version:0,amountCents:0})).data;
 assert.equal((await post({...entry,id:crypto.randomUUID(),month:'2028-02',date:'2028-02-29',version:feb.version})).status,200);

 // Cash and the client ledger remain one transaction through editing, unlinking and deleting.
 const linkedMonth='2027-02';
 let ledgerMonth=(await post({action:'opening',month:linkedMonth,version:0,amountCents:0})).data;
 const saveLinked=async body=>{const result=await post({month:linkedMonth,version:ledgerMonth.version,...body});assert.equal(result.status,200,JSON.stringify(result.data));ledgerMonth=result.data;return ledgerMonth;};
 const linked={...entry,id:crypto.randomUUID(),date:'2027-02-10',workOrderId:null};
 const noClient={...linked,id:crypto.randomUUID(),clientId:null,postToClientAccount:true};
 await saveLinked(noClient);assert.deepEqual(await receiptRows(noClient.id),[]);assert.equal(Boolean(ledgerMonth.entries.find(e=>e.id===noClient.id).postToClientAccount),false,'Income with no client cannot post a client receipt');
 await saveLinked({...linked,postToClientAccount:false});assert.deepEqual(await receiptRows(linked.id),[],'Opt-out income stays only in the cashbook');
 await saveLinked({...linked,editing:true,postToClientAccount:true});
 const linkedReceiptId=(await receiptRows(linked.id))[0].id;
 const newMethod=ledgerMonth.methods.find(m=>m.id!==method);
 const editedLinked={...linked,editing:true,clientId:2,date:'2027-02-18',amountCents:23456,methodId:newMethod.id,description:'Reallocated client receipt',reference:'IP-EDIT'};
 await saveLinked(editedLinked);
 const editedReceipts=await receiptRows(linked.id);assert.equal(editedReceipts.length,1);assert.equal(editedReceipts[0].id,linkedReceiptId,'Editing updates the same receipt rather than inserting another');
 assert.equal(editedReceipts[0].client_id,2);assert.equal(editedReceipts[0].amount,234.56);assert.equal(editedReceipts[0].transaction_date,'2027-02-18');assert.equal(editedReceipts[0].payment_method,newMethod.name);assert.equal(editedReceipts[0].reference,'IP-EDIT');assert.equal(editedReceipts[0].notes,'Reallocated client receipt');
 const treasuryBeforeStale=JSON.stringify(ledgerMonth);
 assert.equal((await post({...editedLinked,month:linkedMonth,version:ledgerMonth.version-1,amountCents:99999,postToClientAccount:false})).status,409);
 assert.equal((await post({action:'delete',id:linked.id,month:linkedMonth,version:ledgerMonth.version-1})).status,409);
 assert.equal(JSON.stringify((await get(linkedMonth)).data),treasuryBeforeStale,'Stale writes do not alter cash balances or rows');assert.deepEqual(await receiptRows(linked.id),editedReceipts,'Stale writes do not alter the linked receipt');
 globalThis.treasurySession={...admin,preview:true};assert.equal((await post({...editedLinked,month:linkedMonth,version:ledgerMonth.version,postToClientAccount:false})).status,403);assert.deepEqual(await receiptRows(linked.id),editedReceipts);globalThis.treasurySession=admin;
 await saveLinked({...editedLinked,postToClientAccount:false});assert.deepEqual(await receiptRows(linked.id),[],'Unchecking the link removes its one credit');
 await saveLinked({...editedLinked,postToClientAccount:true});assert.equal((await receiptRows(linked.id)).length,1);
 await saveLinked({...editedLinked,kind:'expense',categoryId:expense,subcategoryId:expenseSub});assert.deepEqual(await receiptRows(linked.id),[],'Changing income into an expense removes the linked credit');
 await saveLinked({...editedLinked,postToClientAccount:true});assert.equal((await receiptRows(linked.id)).length,1);
 await saveLinked({...editedLinked,clientId:null});assert.deepEqual(await receiptRows(linked.id),[],'Removing the client removes the linked credit');
 await saveLinked({...editedLinked,postToClientAccount:true});
 await db.prepare("INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,payment_method,source_key) VALUES(2,'payment',50,'EGP','2027-02-18','Cash','manual-sentinel')").run();
 await saveLinked({action:'delete',id:linked.id});assert.deepEqual(await receiptRows(linked.id),[],'Deleting cash receipt removes its matching client credit');assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM client_financial_transactions WHERE source_key='manual-sentinel'").first()).count,1,'Deleting the receipt never removes another payment');

 // Existing pre-integration rows default to unlinked; an ordinary edit cannot post history twice.
 const historical={...linked,id:crypto.randomUUID(),date:'2027-02-01',description:'Historical cash receipt'};
 await db.prepare(`INSERT INTO treasury_entries(id,month,date,kind,category_id,subcategory_id,method_id,amount_cents,description,party,reference,client_id,work_order_id,author) VALUES(?,?,?,?,?,?,?,?,?,'','',?,NULL,'Original author')`).bind(historical.id,linkedMonth,historical.date,historical.kind,historical.categoryId,historical.subcategoryId,historical.methodId,historical.amountCents,historical.description,historical.clientId).run();
 ledgerMonth=(await get(linkedMonth)).data;assert.equal(Boolean(ledgerMonth.entries.find(e=>e.id===historical.id).postToClientAccount),false);assert.deepEqual(await receiptRows(historical.id),[]);
 await saveLinked({...historical,editing:true,amountCents:20000});assert.deepEqual(await receiptRows(historical.id),[],'Editing an old cash row preserves its unlinked status');
 await saveLinked({...historical,editing:true,amountCents:20000,postToClientAccount:true});assert.equal((await receiptRows(historical.id))[0].amount,200,'History posts only after explicit opt-in');

 // Force a downstream ledger error and prove the preceding cash write is rolled back too.
 const failingId=crypto.randomUUID(),beforeFailure=JSON.stringify(ledgerMonth);
 await db.prepare("CREATE TRIGGER reject_fixture_receipt BEFORE INSERT ON client_financial_transactions WHEN NEW.reference='FIXTURE-REJECT' BEGIN SELECT RAISE(ABORT,'fixture rejects ledger receipt'); END").run();
 const originalError=console.error;let failure;
 try{console.error=()=>{};failure=await post({...linked,id:failingId,month:linkedMonth,version:ledgerMonth.version,reference:'FIXTURE-REJECT'});}finally{console.error=originalError;}
 assert.equal(failure.status,500);assert.equal(JSON.stringify((await get(linkedMonth)).data),beforeFailure,'A failed ledger insert rolls back the cash entry and month version');assert.deepEqual(await receiptRows(failingId),[]);
 await db.prepare('DROP TRIGGER reject_fixture_receipt').run();

 // Signed income is stored without rebuilding the cashbook and reverses client credit.
 const signedMonth='2027-05',signedMethod=newMethod.id;
 let signedState=(await post({action:'opening',month:signedMonth,version:0,amountCents:100000,balances:[{methodId:signedMethod,amountCents:100000}]})).data;
 const saveSigned=async body=>{const result=await post({month:signedMonth,version:signedState.version,...body});assert.equal(result.status,200,JSON.stringify(result.data));signedState=result.data;return result;};
 const signedEntry={...entry,id:crypto.randomUUID(),date:'2027-05-02',methodId:signedMethod,amountCents:-12345,workOrderId:null,description:'Return client payment'};
 await saveSigned(signedEntry);
 assert.equal(signedState.entries[0].amountCents,-12345);
 assert.equal(signedState.entries[0].balanceCents,87655);
 assert.equal(signedState.incomeCents,-12345);assert.equal(signedState.expenseCents,0);assert.equal(signedState.closingCents,87655);
 assert.equal(signedState.balances.find(b=>b.methodId===signedMethod).incomeCents,-12345);
 assert.equal(signedState.balances.find(b=>b.methodId===signedMethod).closingCents,87655);
 assert.equal((await db.prepare('SELECT amount_cents FROM treasury_entries WHERE id=?').bind(signedEntry.id).first()).amount_cents,12345,'Storage retains the positive magnitude');
 assert.equal((await db.prepare('SELECT income_sign FROM treasury_entries WHERE id=?').bind(signedEntry.id).first()).income_sign,-1);
 const refund=(await receiptRows(signedEntry.id))[0];assert.equal(refund.type,'refund');assert.equal(refund.amount,123.45);assert.equal(refund.client_id,1);
 const nextMonth=(await get('2027-06')).data;
 assert.equal(nextMonth.previousClosingCents,87655);assert.deepEqual(nextMonth.previousBalances,signedState.balances,'Month carry uses signed income');
 const positive={...signedEntry,id:crypto.randomUUID(),date:'2027-05-03',amountCents:20000};
 await saveSigned(positive);assert.equal(signedState.incomeCents,7655);assert.equal(signedState.closingCents,107655);assert.deepEqual(signedState.entries.map(e=>e.balanceCents),[87655,107655]);
 const beforeInvalidSigned=JSON.stringify(signedState);
 for(const amountCents of [0,-100_000_000_001,100_000_000_001,-1.1,null,'-123'])assert.equal((await post({...signedEntry,id:crypto.randomUUID(),month:signedMonth,version:signedState.version,amountCents})).status,400);
 assert.equal(JSON.stringify((await get(signedMonth)).data),beforeInvalidSigned,'Invalid signed requests do not write cashbook or month version');
 await assert.rejects(()=>db.prepare("UPDATE treasury_entries SET kind='expense' WHERE id=?").bind(signedEntry.id).run(),/CHECK constraint/i,'Changing kind requires resetting the original income sign');
 await assert.rejects(()=>db.prepare('UPDATE treasury_entries SET income_sign=0 WHERE id=?').bind(signedEntry.id).run(),/CHECK constraint/i);
 await saveSigned({...signedEntry,editing:true,amountCents:12345});
 let signedReceipts=await receiptRows(signedEntry.id);assert.equal(signedReceipts.length,1);assert.equal(signedReceipts[0].id,refund.id);assert.equal(signedReceipts[0].type,'payment');assert.equal(signedReceipts[0].amount,123.45);
 assert.equal(signedState.incomeCents,32345);assert.equal(signedState.closingCents,132345);
 const negativeEdit={...signedEntry,editing:true,clientId:2,methodId:method,amountCents:-8001};
 await saveSigned(negativeEdit);
 signedReceipts=await receiptRows(signedEntry.id);assert.equal(signedReceipts[0].id,refund.id);assert.equal(signedReceipts[0].type,'refund');assert.equal(signedReceipts[0].client_id,2);assert.equal(signedReceipts[0].amount,80.01);
 assert.equal(signedState.balances.find(b=>b.methodId===method).incomeCents,-8001);assert.equal(signedState.balances.find(b=>b.methodId===signedMethod).incomeCents,20000);
 assert.equal(signedState.closingCents,111999);
 const signedBeforeStale=JSON.stringify(signedState);
 assert.equal((await post({...negativeEdit,month:signedMonth,version:signedState.version-1,amountCents:1})).status,409);
 assert.equal(JSON.stringify((await get(signedMonth)).data),signedBeforeStale);assert.deepEqual(await receiptRows(signedEntry.id),signedReceipts);
 // A failed sign change must roll back both the original receipt and the cashbook.
 await db.prepare("CREATE TRIGGER reject_signed_receipt BEFORE UPDATE ON client_financial_transactions WHEN NEW.reference='REJECT-SIGN' BEGIN SELECT RAISE(ABORT,'fixture signed edit failure'); END").run();
 try{console.error=()=>{};failure=await post({...negativeEdit,month:signedMonth,version:signedState.version,amountCents:8001,reference:'REJECT-SIGN'});}finally{console.error=originalError;}
 assert.equal(failure.status,500);assert.equal(JSON.stringify((await get(signedMonth)).data),signedBeforeStale);assert.deepEqual(await receiptRows(signedEntry.id),signedReceipts);
 await db.prepare('DROP TRIGGER reject_signed_receipt').run();
 await saveSigned({...negativeEdit,postToClientAccount:false});assert.deepEqual(await receiptRows(signedEntry.id),[]);assert.equal(signedState.closingCents,111999,'Opting out keeps the negative treasury movement');
 await saveSigned({...negativeEdit,postToClientAccount:true});assert.equal((await receiptRows(signedEntry.id))[0].type,'refund');
 await saveSigned({...negativeEdit,kind:'expense',categoryId:expense,subcategoryId:expenseSub,amountCents:8001});assert.deepEqual(await receiptRows(signedEntry.id),[]);assert.equal(signedState.incomeCents,20000);assert.equal(signedState.expenseCents,8001);assert.equal(signedState.closingCents,111999,'Changing a refund into an expense resets its sign without changing the balance');
 await saveSigned({...negativeEdit,postToClientAccount:true});assert.equal((await receiptRows(signedEntry.id))[0].type,'refund');assert.equal(signedState.expenseCents,0);
 await saveSigned({action:'delete',id:signedEntry.id});assert.deepEqual(await receiptRows(signedEntry.id),[]);assert.equal(signedState.closingCents,120000);assert.equal(signedState.incomeCents,20000);
 await saveSigned({...signedEntry,id:crypto.randomUUID(),clientId:null,amountCents:-50});assert.equal(signedState.incomeCents,19950,'Negative income without a client remains a normal signed cashbook entry');

 // An expense correction is negative expense, increases cash, and never becomes client credit.
 const expenseMonth='2027-07';
 let expenseState=(await post({action:'opening',month:expenseMonth,version:0,amountCents:100000,balances:[{methodId:method,amountCents:100000}]})).data;
 const saveExpense=async body=>{const result=await post({month:expenseMonth,version:expenseState.version,...body});assert.equal(result.status,200,JSON.stringify(result.data));expenseState=result.data;return result;};
 const returnedExpense={...entry,id:crypto.randomUUID(),date:'2027-07-02',kind:'expense',categoryId:expense,subcategoryId:expenseSub,amountCents:-25001,workOrderId:null,postToClientAccount:true};
 await saveExpense(returnedExpense);
 assert.equal(expenseState.entries[0].amountCents,-25001);assert.equal(expenseState.entries[0].balanceCents,125001);
 assert.equal(expenseState.expenseCents,-25001);assert.equal(expenseState.incomeCents,0);assert.equal(expenseState.closingCents,125001);
 assert.equal(expenseState.entries[0].postToClientAccount,0);assert.deepEqual(await receiptRows(returnedExpense.id),[]);
 assert.deepEqual(await db.prepare('SELECT amount_cents,income_sign,expense_sign FROM treasury_entries WHERE id=?').bind(returnedExpense.id).first(),{amount_cents:25001,income_sign:1,expense_sign:-1});
 const ordinaryExpense={...returnedExpense,id:crypto.randomUUID(),date:'2027-07-03',methodId:signedMethod,amountCents:10000};
 await saveExpense(ordinaryExpense);
 const julyIncome={...entry,id:crypto.randomUUID(),date:'2027-07-04',amountCents:5000,workOrderId:null};
 await saveExpense(julyIncome);
 assert.deepEqual(expenseState.entries.map(e=>e.balanceCents),[125001,115001,120001]);assert.equal(expenseState.expenseCents,-15001);assert.equal(expenseState.incomeCents,5000);
 assert.equal(expenseState.balances.find(b=>b.methodId===method).closingCents,130001);assert.equal(expenseState.balances.find(b=>b.methodId===signedMethod).closingCents,-10000);
 for(const key of ['incomeCents','expenseCents','closingCents'])assert.equal(expenseState.balances.reduce((sum,b)=>sum+b[key],0),expenseState[key]);
 const august=(await get('2027-08')).data;assert.equal(august.previousClosingCents,120001);assert.deepEqual(august.previousBalances,expenseState.balances);
 const beforeInvalidExpense=JSON.stringify(expenseState);
 for(const amountCents of [0,-1.1,-100_000_000_001,null])assert.equal((await post({...returnedExpense,id:crypto.randomUUID(),month:expenseMonth,version:expenseState.version,amountCents})).status,400);
 assert.equal(JSON.stringify((await get(expenseMonth)).data),beforeInvalidExpense);
 await assert.rejects(()=>db.prepare('UPDATE treasury_entries SET expense_sign=0 WHERE id=?').bind(returnedExpense.id).run(),/CHECK constraint/i);
 await assert.rejects(()=>db.prepare("UPDATE treasury_entries SET kind='income' WHERE id=?").bind(returnedExpense.id).run(),/CHECK constraint/i,'Kind changes reset both signs together');
 await saveExpense({...returnedExpense,editing:true,amountCents:25001});assert.equal(expenseState.expenseCents,35001);assert.equal(expenseState.closingCents,69999);
 const expenseCorrection={...returnedExpense,editing:true,methodId:signedMethod,amountCents:-5000};
 await saveExpense(expenseCorrection);assert.equal(expenseState.expenseCents,5000);assert.equal(expenseState.closingCents,100000);assert.deepEqual(await receiptRows(returnedExpense.id),[]);
 assert.equal(expenseState.balances.find(b=>b.methodId===method).expenseCents,0);assert.equal(expenseState.balances.find(b=>b.methodId===signedMethod).expenseCents,5000);
 const incomeCorrection={...expenseCorrection,kind:'income',categoryId:income,subcategoryId:incomeSub};
 await saveExpense(incomeCorrection);assert.equal(expenseState.incomeCents,0);assert.equal(expenseState.expenseCents,10000);assert.equal(expenseState.closingCents,90000);assert.equal((await receiptRows(returnedExpense.id))[0].type,'refund');
 assert.deepEqual(await db.prepare('SELECT income_sign,expense_sign FROM treasury_entries WHERE id=?').bind(returnedExpense.id).first(),{income_sign:-1,expense_sign:1});
 const beforeKindFailure=JSON.stringify(expenseState),receiptBeforeKindFailure=await receiptRows(returnedExpense.id);
 await db.prepare(`CREATE TRIGGER reject_expense_unlink BEFORE DELETE ON client_financial_transactions WHEN OLD.source_key='treasury-payment:${returnedExpense.id}' BEGIN SELECT RAISE(ABORT,'fixture unlink failure'); END`).run();
 try{console.error=()=>{};failure=await post({...expenseCorrection,month:expenseMonth,version:expenseState.version});}finally{console.error=originalError;}
 assert.equal(failure.status,500);assert.equal(JSON.stringify((await get(expenseMonth)).data),beforeKindFailure);assert.deepEqual(await receiptRows(returnedExpense.id),receiptBeforeKindFailure,'Failed kind change preserves the linked income receipt atomically');
 await db.prepare('DROP TRIGGER reject_expense_unlink').run();
 await saveExpense(expenseCorrection);assert.equal(expenseState.closingCents,100000);assert.equal(expenseState.incomeCents,5000);assert.equal(expenseState.expenseCents,5000);assert.deepEqual(await receiptRows(returnedExpense.id),[]);
 assert.deepEqual(await db.prepare('SELECT income_sign,expense_sign FROM treasury_entries WHERE id=?').bind(returnedExpense.id).first(),{income_sign:1,expense_sign:-1});
 const expenseVersion=expenseState.version;
 const concurrentExpense=await Promise.all([post({...expenseCorrection,month:expenseMonth,version:expenseVersion}),post({...expenseCorrection,month:expenseMonth,version:expenseVersion})]);
 assert.deepEqual(concurrentExpense.map(r=>r.status).sort(),[200,409]);expenseState=(await get(expenseMonth)).data;assert.equal(expenseState.closingCents,100000);
 await saveExpense({action:'delete',id:returnedExpense.id});assert.equal(expenseState.closingCents,95000);assert.equal(expenseState.expenseCents,10000);
 await saveExpense({action:'delete',id:ordinaryExpense.id});assert.equal(expenseState.closingCents,105000);assert.equal(expenseState.expenseCents,0);
});

test('Treasury edits and deletions synchronize the real client statement atomically',async t=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 await mkdir('work',{recursive:true});
 await build({stdin:{contents:"export {GET as treasuryGet,POST as treasuryPost} from './app/api/treasury/route';export {GET as ledgerGet,POST as ledgerPost} from './app/api/client-ledger/route';export {database,closeTestDatabase} from './app/lib/database';",resolveDir:process.cwd()},outfile:'work/treasury-ledger-sync-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-sync-fixture',setup(b){
  b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'sync-fixture'}));
  b.onLoad({filter:/.*/,namespace:'sync-fixture'},()=>({contents:"export async function getSession(){return globalThis.treasurySyncSession}export async function requirePermission(){return globalThis.treasurySyncSession?null:Response.json({},{status:401})}"}));
  b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async args=>({contents:(await readFile(args.path,'utf8'))+'\nexport function closeTestDatabase(){client?.close();client=null;}',loader:'ts'}));
 }}]});
 const app=await import('../work/treasury-ledger-sync-test.mjs'),db=app.database;
 t.after(()=>{app.closeTestDatabase();delete globalThis.treasurySyncSession;});
 globalThis.treasurySyncSession={userId:1,username:'fixture-admin',displayName:'Fixture Admin',isAdmin:true,permissions:[],clientId:null};
 await db.batch([
  db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),
  db.prepare("INSERT INTO clients VALUES(1,'Sign fixture','Sign fixture'),(2,'Unrelated client','Unrelated client')"),
  db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,username TEXT,display_name TEXT)'),
  db.prepare("INSERT INTO auth_users VALUES(1,'fixture-admin','Fixture Admin')"),
  db.prepare('CREATE TABLE categories(id INTEGER PRIMARY KEY,name TEXT,prefix TEXT)'),
  db.prepare("INSERT INTO categories VALUES(1,'Agency Fees','AF')"),
  db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT,client_id INTEGER,currency TEXT,date TEXT,total REAL,status TEXT,generated_code TEXT,created_by_name TEXT,created_at TEXT,updated_at TEXT,category_id INTEGER DEFAULT 1)'),
  db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,client_id INTEGER)'),
 ]);
 const readTreasury=async(month='2026-12')=>{const response=await app.treasuryGet(new Request('http://fixture.test/api/treasury?month='+month));assert.equal(response.status,200);return response.json();};
 const readLedger=async(clientId=1)=>{const response=await app.ledgerGet(new Request(`http://fixture.test/api/client-ledger?year=2026&currency=EGP&clientId=${clientId}`));assert.equal(response.status,200);return response.json();};
 const post=async body=>{const response=await app.treasuryPost(new Request('http://fixture.test/api/treasury',{method:'POST',body:JSON.stringify({month:'2026-12',...body})}));return {status:response.status,data:await response.json()};};
 let treasury=await readTreasury();await readLedger();
 const income=treasury.categories.find(c=>c.kind==='income'),expense=treasury.categories.find(c=>c.kind==='expense');
 const incomeSub=treasury.subcategories.find(c=>c.categoryId===income.id),expenseSub=treasury.subcategories.find(c=>c.categoryId===expense.id);
 const insta=treasury.methods.find(m=>m.name==='InstaPay'),cash=treasury.methods.find(m=>m.name==='نقدي');assert.ok(insta&&cash);
 await db.batch([
  db.prepare("INSERT INTO client_ledger_history(client_id,date,reporting_year,currency,debit_cents,is_opening,source_key) VALUES(1,'2026-01-01',2026,'EGP',50000,1,'sync-opening:1')"),
  db.prepare("INSERT INTO client_ledger_history(client_id,date,reporting_year,currency,debit_cents,is_opening,source_key) VALUES(2,'2026-01-01',2026,'EGP',75000,1,'sync-opening:2')"),
  db.prepare("INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,source_key) VALUES(2,'payment',50,'EGP','2026-12-01','sync-unrelated-payment')"),
 ]);
 const unrelatedBefore=await db.prepare("SELECT * FROM client_financial_transactions WHERE source_key='sync-unrelated-payment'").first();
 const save=async body=>{const response=await post({version:treasury.version,...body});assert.equal(response.status,200,JSON.stringify(response.data));treasury=response.data;return treasury;};
 await save({action:'opening',amountCents:100000,balances:[{methodId:insta.id,amountCents:100000}]});
 const entry={action:'save',id:crypto.randomUUID(),editing:false,date:'2026-12-28',kind:'income',categoryId:income.id,subcategoryId:incomeSub.id,methodId:insta.id,amountCents:10000,description:'Signed receipt fixture',party:'',reference:'SYNC-1',clientId:1,workOrderId:null,postToClientAccount:true};
 const receiptRows=async()=>(await db.prepare('SELECT * FROM client_financial_transactions WHERE source_key=?').bind('treasury-payment:'+entry.id).all()).results;
 let receiptId;
 const assertBoth=async(amount,clientId=1,methodId=insta.id)=>{
  treasury=await readTreasury();
  assert.equal(treasury.entries.length,1,'Sign changes keep one cashbook movement');
  assert.equal(treasury.entries[0].id,entry.id);assert.equal(treasury.entries[0].amountCents,amount);
  assert.equal(treasury.incomeCents,amount);assert.equal(treasury.closingCents,100000+amount);assert.equal(treasury.entries[0].balanceCents,100000+amount);
  assert.equal(treasury.balances.find(b=>b.methodId===insta.id).closingCents,100000+(methodId===insta.id?amount:0));
  assert.equal(treasury.balances.find(b=>b.methodId===cash.id).closingCents,methodId===cash.id?amount:0);
  const stored=await receiptRows();assert.equal(stored.length,1,'One source key always maps to one client movement');
  receiptId??=stored[0].id;assert.equal(stored[0].id,receiptId,'Sign edits update the original receipt ID');
  assert.equal(stored[0].amount,Math.abs(amount)/100);assert.equal(stored[0].ledger_sign,1);assert.equal(stored[0].type,amount<0?'refund':'payment');
  const ledger=await readLedger(clientId),movement=ledger.entries.find(e=>e.source==='transaction'&&e.id===receiptId);
  assert.ok(movement);assert.equal(ledger.entries.filter(e=>e.source==='transaction'&&e.id===receiptId).length,1);
  assert.equal(movement.debitCents,0);assert.equal(movement.creditCents,amount);assert.equal(movement.editable,false);
  assert.equal(movement.sourceLabel,amount<0?'تسوية':'Treasury receipt');
  const baseline=clientId===1?50000:70000;
  const account=ledger.accounts.find(a=>a.clientId===clientId);
  assert.equal(account.creditCents,amount+(clientId===2?5000:0));assert.equal(account.balanceCents,baseline-amount);assert.equal(movement.balanceCents,baseline-amount);
  const other=await readLedger(clientId===1?2:1);
  assert.equal(other.entries.some(e=>e.source==='transaction'&&e.id===receiptId),false);
  assert.equal(other.accounts.find(a=>a.clientId!==clientId).balanceCents,clientId===1?70000:50000);
  const next=await readTreasury('2027-01');assert.equal(next.previousClosingCents,100000+amount);assert.deepEqual(next.previousBalances,treasury.balances);
  assert.deepEqual(await db.prepare("SELECT * FROM client_financial_transactions WHERE source_key='sync-unrelated-payment'").first(),unrelatedBefore);
 };
 await t.test('positive to negative and back updates both balances and preserves one receipt',async()=>{
  await save(entry);await assertBoth(10000);
  await save({...entry,editing:true,amountCents:-10000,postToClientAccount:undefined});await assertBoth(-10000);
  await save({...entry,editing:true});await assertBoth(10000);
  await save({...entry,editing:true,amountCents:-25025});await assertBoth(-25025);
  await save({...entry,editing:true,amountCents:25025});await assertBoth(25025);
 });
 await t.test('replay and simultaneous sign edits cannot double count either ledger',async()=>{
  const version=treasury.version,body={...entry,editing:true,amountCents:-10000,version};
  const results=await Promise.all([post(body),post(body)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);await assertBoth(-10000);
  assert.equal((await post(body)).status,409,'A retried stale save cannot apply twice');await assertBoth(-10000);
  await save({...body,version:treasury.version});await assertBoth(-10000);
 });
 await t.test('an interrupted client update rolls back the sign, month version and both balances',async()=>{
  const beforeTreasury=await readTreasury(),beforeLedger=await readLedger(),beforeRows=await receiptRows();
  await db.prepare("CREATE TRIGGER reject_sync_sign BEFORE UPDATE ON client_financial_transactions WHEN NEW.reference='SYNC-FAIL' BEGIN SELECT RAISE(ABORT,'fixture rejected receipt update'); END").run();
  const originalError=console.error;let response;
  try{console.error=()=>{};response=await post({...entry,editing:true,amountCents:10000,version:treasury.version,reference:'SYNC-FAIL'});}finally{console.error=originalError;await db.prepare('DROP TRIGGER reject_sync_sign').run();}
  assert.equal(response.status,500);assert.deepEqual(await readTreasury(),beforeTreasury);assert.deepEqual(await readLedger(),beforeLedger);assert.deepEqual(await receiptRows(),beforeRows);
  await save({...entry,editing:true});await assertBoth(10000);
 });
 await t.test('changing client and payment method moves the same signed receipt and protects it from direct ledger edits',async()=>{
  await save({...entry,editing:true,amountCents:-12345,clientId:2,methodId:cash.id});await assertBoth(-12345,2,cash.id);
  const ledger=await readLedger(2),movement=ledger.entries.find(e=>e.source==='transaction'&&e.id===receiptId);
  const response=await app.ledgerPost(new Request('http://fixture.test/api/client-ledger?year=2026&currency=EGP&clientId=2',{method:'POST',body:JSON.stringify({action:'saveTransaction',id:receiptId,version:movement.version,requestId:crypto.randomUUID(),clientId:2,documentId:null,type:'payment',amountCents:12345,currency:'EGP',date:'2026-12-28',category:'Test',description:'Invalid direct treasury edit'})}));
  assert.equal(response.status,403);await assertBoth(-12345,2,cash.id);
  await save({...entry,editing:true});await assertBoth(10000);
 });
 await t.test('expense sign changes adjust cash without creating an unrelated client receipt',async()=>{
  const beforeLedger=await readLedger();
  const expenseEntry={...entry,id:crypto.randomUUID(),kind:'expense',categoryId:expense.id,subcategoryId:expenseSub.id,amountCents:2000};
  await save(expenseEntry);assert.equal(treasury.closingCents,108000);assert.deepEqual(await readLedger(),beforeLedger);
  await save({...expenseEntry,editing:true,amountCents:-2000});assert.equal(treasury.closingCents,112000);assert.deepEqual(await readLedger(),beforeLedger);
  await save({...expenseEntry,editing:true});assert.equal(treasury.closingCents,108000);assert.deepEqual(await readLedger(),beforeLedger);
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM client_financial_transactions WHERE source_key=?').bind('treasury-payment:'+expenseEntry.id).first()).count,0);
  await save({action:'delete',id:expenseEntry.id});await assertBoth(10000);
 });

 // Exercise deletion through both real APIs, including other receipts for the same client.
 const snapshotDeletion=async()=>({
  treasury:await readTreasury(),
  ledger:await readLedger(),
  otherLedger:await readLedger(2),
  cashRows:(await db.prepare('SELECT * FROM treasury_entries ORDER BY id').all()).results,
  transactionRows:(await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results,
  historyRows:(await db.prepare('SELECT * FROM client_ledger_history ORDER BY id').all()).results,
  documentRows:(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,
 });
 const assertDeleted=async(id,before)=>{
  const sourceKey='treasury-payment:'+id;
  const removed=before.treasury.entries.find(e=>e.id===id),amount=removed.amountCents;
  const receipt=before.transactionRows.find(row=>row.source_key===sourceKey);assert.ok(receipt);
  const after=await snapshotDeletion();treasury=after.treasury;
  assert.deepEqual(after.cashRows,before.cashRows.filter(row=>row.id!==id),'All other cashbook records remain byte-for-byte unchanged');
  assert.deepEqual(after.transactionRows,before.transactionRows.filter(row=>row.source_key!==sourceKey),'Only the exact linked receipt is removed, even with matching amounts or descriptions');
  assert.deepEqual(after.historyRows,before.historyRows);assert.deepEqual(after.documentRows,before.documentRows);
  assert.equal(after.treasury.version,before.treasury.version+1);
  assert.equal(after.treasury.incomeCents,before.treasury.incomeCents-amount);
  assert.equal(after.treasury.expenseCents,before.treasury.expenseCents);
  assert.equal(after.treasury.closingCents,before.treasury.closingCents-amount);
  const removedIndex=before.treasury.entries.findIndex(e=>e.id===id);
  assert.deepEqual(after.treasury.entries,before.treasury.entries.flatMap((e,index)=>e.id===id?[]:[{...e,balanceCents:e.balanceCents-(index>removedIndex?amount:0)}]));
  assert.deepEqual(after.treasury.balances,before.treasury.balances.map(b=>b.methodId===removed.methodId?{...b,incomeCents:b.incomeCents-amount,closingCents:b.closingCents-amount}:b));
  const selected=removed.clientId===1?'ledger':'otherLedger',unrelated=removed.clientId===1?'otherLedger':'ledger';
  const removedLedgerIndex=before[selected].entries.findIndex(e=>e.source==='transaction'&&e.id===receipt.id);assert.ok(removedLedgerIndex>=0);
  assert.deepEqual(after[selected].entries,before[selected].entries.flatMap((e,index)=>e.source==='transaction'&&e.id===receipt.id?[]:[{...e,balanceCents:e.balanceCents+(index>removedLedgerIndex?amount:0)}]));
  assert.deepEqual(after[selected].accounts,before[selected].accounts.map(a=>a.clientId===removed.clientId?{...a,creditCents:a.creditCents-amount,balanceCents:a.balanceCents+amount,entryCount:a.entryCount-1}:a));
  assert.deepEqual(after[unrelated].entries,before[unrelated].entries,'Another client keeps every movement and its running balance');
  const next=await readTreasury('2027-01');assert.equal(next.previousClosingCents,after.treasury.closingCents);assert.deepEqual(next.previousBalances,after.treasury.balances);
  return after;
 };
 await t.test('deleting positive and negative receipts removes only their own linked movement',async()=>{
  await db.prepare("INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,source_key,notes) VALUES(1,'payment',123.45,'EGP','2026-12-15','sync-delete-manual','Same description')").run();
  await save({...entry,id:crypto.randomUUID(),date:'2026-12-20',amountCents:12345,description:'Same description'});
  await save({...entry,id:crypto.randomUUID(),date:'2026-12-20',amountCents:12345,description:'Same description',clientId:2});
  for(const amountCents of [12345,-12345]){
   const target={...entry,id:crypto.randomUUID(),date:'2026-12-15',amountCents,description:'Same description'};
   await save(target);const before=await snapshotDeletion();
   await save({action:'delete',id:target.id});const after=await assertDeleted(target.id,before);
   assert.equal((await post({action:'delete',id:target.id,version:before.treasury.version})).status,409,'A replay with the original version cannot subtract twice');
   assert.equal((await post({action:'delete',id:target.id,version:after.treasury.version})).status,409,'Deleting a missing UUID cannot touch another receipt');
   assert.deepEqual(await snapshotDeletion(),after);
  }
 });
 await t.test('a stale delete preserves a newly edited receipt and wrong-month deletes preserve all movements',async()=>{
  const target={...entry,id:crypto.randomUUID(),date:'2026-12-18',amountCents:8751,clientId:2,methodId:cash.id};
  await save(target);const staleVersion=treasury.version;
  await save({...target,editing:true,amountCents:-8751});const before=await snapshotDeletion();
  assert.equal((await post({action:'delete',id:target.id,version:staleVersion})).status,409);
  const otherMonth=await post({action:'opening',month:'2027-02',version:0,amountCents:1000});assert.equal(otherMonth.status,200);
  assert.equal((await post({action:'delete',month:'2027-02',id:target.id,version:otherMonth.data.version})).status,409);
  assert.deepEqual(await readTreasury('2027-02'),otherMonth.data);
  assert.deepEqual(await snapshotDeletion(),before);
  await save({action:'delete',id:target.id});await assertDeleted(target.id,before);
 });
 await t.test('simultaneous deletes apply exactly once to cash and the client statement',async()=>{
  const target={...entry,id:crypto.randomUUID(),date:'2026-12-19',amountCents:-4001};
  await save(target);const before=await snapshotDeletion();
  const body={action:'delete',id:target.id,version:treasury.version};
  const results=await Promise.all([post(body),post(body)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  await assertDeleted(target.id,before);
 });
 await t.test('a failed linked-receipt deletion restores both sides and leaves unrelated movements intact',async()=>{
  const target={...entry,id:crypto.randomUUID(),date:'2026-12-17',amountCents:6251,clientId:2,methodId:cash.id};
  await save(target);const before=await snapshotDeletion();
  await db.prepare(`CREATE TRIGGER reject_sync_delete BEFORE DELETE ON client_financial_transactions WHEN OLD.source_key='treasury-payment:${target.id}' BEGIN SELECT RAISE(ABORT,'fixture rejected linked receipt deletion'); END`).run();
  const originalError=console.error;let response;
  try{console.error=()=>{};response=await post({action:'delete',id:target.id,version:treasury.version});}finally{console.error=originalError;await db.prepare('DROP TRIGGER reject_sync_delete').run();}
  assert.equal(response.status,500);assert.deepEqual(await snapshotDeletion(),before,'The cash delete and month-version increment roll back if the linked delete fails');
  await save({action:'delete',id:target.id});await assertDeleted(target.id,before);
 });
});
