import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';

test('client ledger preserves signed imported history, isolates periods/currencies, and derives invoice debits exactly once', async () => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work', {recursive:true});
  await build({stdin:{contents:"export * from './app/api/client-ledger/route'; export * from './app/lib/client-ledger'; export {database} from './app/lib/database'; export {restoreTrash,archiveStatement} from './app/lib/trash';",resolveDir:process.cwd()},outfile:'work/client-ledger-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-auth',setup(b){b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export async function getSession(){return globalThis.ledgerSession} export async function requirePermission(){const s=globalThis.ledgerSession;return !s?Response.json({}, {status:401}):(!s.isAdmin&&!s.permissions.includes('finance'))?Response.json({}, {status:403}):null}`}));}}]});
  const app = await import('../work/client-ledger-test.mjs');
  const db = app.database;
  await db.batch([
    db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),
    db.prepare("INSERT INTO clients VALUES(1,'First','First Brand'),(2,'Second','Second Brand'),(3,'Third','Third Brand')"),
    db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,username TEXT,display_name TEXT)'),
    db.prepare("INSERT INTO auth_users VALUES(1,'admin','Administrator')"),
    db.prepare(`CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT,client_id INTEGER,currency TEXT,date TEXT,total REAL,status TEXT,generated_code TEXT,created_by_name TEXT,created_at TEXT,updated_at TEXT,category_id INTEGER DEFAULT 1)`),
  ]);
  const admin = {userId:1,username:'admin',displayName:'Administrator',isAdmin:true,permissions:[],clientId:null};
  const url = params => 'http://fixture.test/api/client-ledger?'+new URLSearchParams({year:'2026',currency:'EGP',...params});
  const get = async params => {const response=await app.GET(new Request(url(params)));return {status:response.status,data:await response.json()};};
  const post = async (body,params={clientId:'1'},headers={}) => {const response=await app.POST(new Request(url(params),{method:'POST',headers,body:JSON.stringify(body)}));return {status:response.status,data:await response.json()};};
  globalThis.ledgerSession = null;
  assert.equal((await get()).status,401);
  globalThis.ledgerSession = {...admin,isAdmin:false,permissions:['clients']};
  assert.equal((await get()).status,403);
  globalThis.ledgerSession = {...admin,clientId:1};
  assert.equal((await get()).status,403);
  globalThis.ledgerSession = admin;
  let state = (await get({clientId:'1'})).data;
  assert.equal(state.accounts.length,3);
  assert.equal(state.entries.length,0,'Schema setup never imports the retired workbook');
  assert.equal(state.importInfo,null);
  assert.equal((await get({month:'13'})).status,400);
  assert.equal((await get({clientId:'999'})).status,404);
  const history = [
    [1,'2026-01-01',10000,0,1],
    [1,'2026-01-10',10000,0,0],
    [1,'2026-01-20',0,3000,0],
    [1,'2026-01-21',0,-100,0],
    [1,'',0,700,0],
    [1,'2026-01-22',0,0,0],
    [2,'2026-01-01',-2000,0,1],
  ];
  await db.batch(history.map(([clientId,date,debit,credit,opening],index)=>db.prepare(`INSERT INTO client_ledger_history(client_id,date,reporting_year,currency,category,description,debit_cents,credit_cents,is_opening,source_key,source_file,source_sheet,source_row) VALUES(?,?,2026,'EGP','Agency Fee',?,?,?,?,?,'Fixture.xlsx','First',?)`).bind(clientId,date,`Source ${index}`,debit,credit,opening,`fixture:${index}`,index+10)));
  const addInvoice = async (id,clientId,total,status='Sent',currency='EGP',created='2026-12-21 10:00:00') => db.prepare(`INSERT INTO documents(id,type,client_id,currency,date,total,status,generated_code,created_by_name,created_at,updated_at) VALUES(?,'invoice',?,?,'2026-01-25',?,?,?,'Administrator',?,'')`).bind(id,clientId,currency,total,status,`INV-${id}`,created).run();
  await addInvoice(1,1,80);
  await addInvoice(2,1,100,'Draft');
  await addInvoice(3,1,20);
  await addInvoice(4,1,10,'Paid');
  await addInvoice(5,1,200,'Rejected');
  await addInvoice(6,3,50,'Sent','USD');
  await db.prepare("INSERT INTO documents(type,client_id,currency,date,total,status,generated_code,created_by_name,created_at,updated_at) VALUES('quotation',1,'EGP','2026-01-25',900,'Approved','Q-1','Administrator','2026-12-21 10:00:00','')").run();
  await db.prepare("INSERT INTO client_ledger_invoice_exclusions VALUES(1,'2026-12-21 10:00:00','Included in workbook baseline')").run();
  state = (await get({clientId:'1'})).data;
  let account = state.accounts.find(a=>a.clientId===1);
  assert.equal(account.openingCents,10000);
  assert.equal(account.debitCents,13000);
  assert.equal(account.creditCents,4600);
  assert.equal(account.balanceCents,18400);
  assert.equal(account.undatedCount,1);
  assert.equal(state.entries.at(-1).date,'','Unknown dates remain unknown');
  assert.equal(state.entries.at(-1).balanceCents,18400);
  assert.equal(state.entries.filter(e=>e.source==='invoice').length,2);
  assert.equal(state.entries.filter(e=>e.source==='inferred-payment').length,1);
  assert.equal(state.entries.find(e=>e.description==='Source 5').debitCents,0,'Zero source rows are retained');
  assert.equal(state.entries.find(e=>e.description==='Source 3').creditCents,-100,'Negative amounts stay on the source side');
  assert.equal(state.totals.balanceCents,16400);
  assert.equal(state.totals.advanceCents,2000);
  assert.deepEqual(state.currencies,['EGP','USD']);
  assert.equal((await get({currency:'USD'})).data.totals.balanceCents,5000);
  const january = (await get({month:'1',clientId:'1'})).data;
  assert.equal(january.accounts.find(a=>a.clientId===1).balanceCents,19100);
  assert.equal(january.entries.some(e=>!e.date),false,'Undated source rows are not assigned an invented month');
  assert.equal(january.accounts.find(a=>a.clientId===1).undatedCount,1);
  const nextYear = (await get({year:'2027',clientId:'1'})).data;
  assert.equal(nextYear.accounts.find(a=>a.clientId===1).openingCents,18400,'Annual closing carries into the next year');
  assert.equal(nextYear.entries.length,0);
  await db.prepare('DELETE FROM documents WHERE id=1').run();
  await addInvoice(1,1,80,'Sent','EGP','2026-12-22 10:00:00');
  assert.equal((await get({clientId:'1'})).data.accounts.find(a=>a.clientId===1).balanceCents,26400,'Reused IDs with a different creation timestamp do not inherit baseline exclusions');
  await db.prepare("UPDATE documents SET created_at='2026-12-21 10:00:00' WHERE id=1").run();
  assert.equal((await get({clientId:'1'})).data.accounts.find(a=>a.clientId===1).balanceCents,18400,'Restored original invoice keeps its baseline exclusion');

  await test('payments are idempotent, permission protected, allocated safely and synchronize invoice status',async()=>{
    const movement = {action:'saveTransaction',requestId:crypto.randomUUID(),clientId:1,documentId:3,type:'payment',amountCents:800,currency:'EGP',date:'2026-12-21',category:'Client payment',description:'Receipt',paymentMethod:'InstaPay',reference:'receipt-1'};
    globalThis.ledgerSession = {...admin,preview:true};
    assert.equal((await post(movement)).status,403);
    globalThis.ledgerSession = admin;
    assert.equal((await post(movement,undefined,{origin:'https://untrusted.invalid'})).status,403);
    assert.equal((await post({...movement,documentId:2})).status,400,'Draft invoices cannot receive allocations');
    assert.equal((await post({...movement,type:'charge'})).status,400,'A manual charge cannot duplicate an invoice debit');
    assert.equal((await post({...movement,clientId:2})).status,400);
    assert.equal((await post({...movement,currency:'USD'})).status,400);
    assert.equal((await post({...movement,amountCents:2001})).status,409,'Overpayment is rolled back');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM client_financial_transactions').first()).n,0);
    const repeats = await Promise.all([post(movement),post(movement)]);
    assert.deepEqual(repeats.map(r=>r.status),[200,200]);
    state = (await get({clientId:'1'})).data;
    assert.equal(state.entries.filter(e=>e.source==='transaction').length,1);
    assert.equal(state.invoices.find(i=>i.id===3).status,'Partially paid');
    assert.equal(state.invoices.find(i=>i.id===3).remainingCents,1200);
    assert.equal((await post({...movement,amountCents:900})).status,409,'Request IDs cannot be reused for different amounts');
    const saved = state.entries.find(e=>e.source==='transaction');
    const edit = {...movement,id:saved.id,version:saved.version,amountCents:2000};
    const parallel = await Promise.all([post(edit),post(edit)]);
    assert.deepEqual(parallel.map(r=>r.status).sort(),[200,409],'Concurrent edits cannot overwrite each other');
    state = (await get({clientId:'1'})).data;
    assert.equal(state.invoices.find(i=>i.id===3).status,'Paid');
    assert.equal(state.invoices.find(i=>i.id===3).remainingCents,0);
    assert.equal(state.entries.filter(e=>e.source==='inferred-payment'&&e.documentId===3).length,0,'Explicit payment replaces inference');
    const full = state.entries.find(e=>e.source==='transaction');
    assert.equal((await post({action:'deleteEntry',source:'transaction',id:full.id,version:saved.version})).status,409);
    const deleted = await post({action:'deleteEntry',source:'transaction',id:full.id,version:full.version});
    assert.equal(deleted.status,200);
    assert.equal(deleted.data.invoices.find(i=>i.id===3).status,'Sent');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM trash_items WHERE source_table='client_financial_transactions'").first()).n,1);
    const archivedPayment = await db.prepare("SELECT id FROM trash_items WHERE source_table='client_financial_transactions' AND source_id=?").bind(full.id).first();
    const replacement = await post({...movement,requestId:crypto.randomUUID(),amountCents:2000});
    assert.equal(replacement.status,200);
    await assert.rejects(app.restoreTrash(archivedPayment.id),/Cannot restore: the linked invoice or its payments changed/,'A replacement receipt prevents restoring a duplicate full payment');
    assert.equal((await db.prepare('SELECT SUM(amount) AS total FROM client_financial_transactions WHERE document_id=3').first()).total,20);
    assert.ok(await db.prepare('SELECT id FROM trash_items WHERE id=?').bind(archivedPayment.id).first(),'Failed restoration keeps the recoverable source row');
    const replacementEntry = replacement.data.entries.find(e=>e.source==='transaction'&&e.documentId===3);
    assert.equal((await post({action:'deleteEntry',source:'transaction',id:replacementEntry.id,version:replacementEntry.version})).status,200);
    await app.restoreTrash(archivedPayment.id);
    assert.equal((await get({clientId:'1'})).data.invoices.find(i=>i.id===3).status,'Paid','Restoring a payment restores the paid badge from actual receipts');
    await db.prepare("INSERT INTO client_financial_transactions(client_id,document_id,type,amount,currency,transaction_date,payment_method,source_key) VALUES(1,1,'payment',5,'EGP','2026-12-21','Invoice payment','invoice-payment:1')").run();
    const named = (await get({clientId:'1'})).data.entries.find(e=>e.documentId===1&&e.sourceLabel==='Invoice payment');
    assert.equal((await post({...movement,id:named.id,version:named.version,documentId:null})).status,400,'Named invoice-payment rows cannot be detached');
    assert.equal((await post({...movement,id:named.id,version:named.version,documentId:1,type:'credit'})).status,400,'Named invoice-payment rows cannot change type');
    const unallocated = {...movement,requestId:crypto.randomUUID(),documentId:null,amountCents:100000};
    assert.equal((await post(unallocated)).status,200,'Prepayments may exceed current invoice balances when unallocated');
    assert.equal((await post({...movement,requestId:crypto.randomUUID(),documentId:1,amountCents:1000})).status,200,'Explicit payments against baseline invoices remain allowed');
    await db.prepare(`INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,payment_method,source_key,notes) VALUES(1,'payment',5,'EGP','2026-12-21','Cash','treasury-payment:fixture','Linked treasury receipt')`).run();
    const linked = (await get({clientId:'1'})).data.entries.find(e=>e.sourceLabel==='Treasury receipt');
    assert.equal(linked.editable,false);
    assert.equal((await post({...movement,id:linked.id,version:linked.version})).status,403);
    assert.equal((await post({action:'deleteEntry',source:'transaction',id:linked.id,version:linked.version})).status,403);
  });

  await test('restoring an invoice checks relinked receipts and recalculates badges from surviving payments',async()=>{
    await addInvoice(20,1,20);
    const receipt = await post({action:'saveTransaction',requestId:crypto.randomUUID(),clientId:1,documentId:20,type:'payment',amountCents:1000,currency:'EGP',date:'2026-12-21',category:'',description:'Restoration receipt',paymentMethod:'Cash',reference:''});
    assert.equal(receipt.status,200);
    const payment=receipt.data.entries.find(e=>e.source==='transaction'&&e.documentId===20);
    await db.batch([await app.archiveStatement('documents','id=?',[20],admin),db.prepare('DELETE FROM documents WHERE id=20')]);
    const archived = await db.prepare("SELECT id FROM trash_items WHERE source_table='documents' AND source_id=20").first();
    assert.equal((await db.prepare('SELECT document_id FROM client_financial_transactions WHERE id=?').bind(payment.id).first()).document_id,null);
    await db.prepare('UPDATE client_financial_transactions SET amount=30 WHERE id=?').bind(payment.id).run();
    await assert.rejects(app.restoreTrash(archived.id),/Cannot restore: the linked invoice or its payments changed/,'Relinking an increased orphan receipt must not overpay the restored invoice');
    assert.equal(await db.prepare('SELECT id FROM documents WHERE id=20').first(),null);
    assert.equal((await db.prepare('SELECT document_id FROM client_financial_transactions WHERE id=?').bind(payment.id).first()).document_id,null,'Failed relinking rolls back atomically');
    await db.prepare("UPDATE client_financial_transactions SET amount=10,client_id=2,currency='USD' WHERE id=?").bind(payment.id).run();
    await assert.rejects(app.restoreTrash(archived.id),/Cannot restore: the linked invoice or its payments changed/,'Reassigned payments cannot attach to the wrong client/currency');
    await db.prepare("UPDATE client_financial_transactions SET client_id=1,currency='EGP' WHERE id=?").bind(payment.id).run();
    await app.restoreTrash(archived.id);
    assert.equal((await db.prepare('SELECT status FROM documents WHERE id=20').first()).status,'Partially paid');
    await addInvoice(21,1,20);
    const full = await post({action:'saveTransaction',requestId:crypto.randomUUID(),clientId:1,documentId:21,type:'payment',amountCents:2000,currency:'EGP',date:'2026-12-21',category:'',description:'Deleted orphan payment',paymentMethod:'Cash',reference:''});
    assert.equal(full.status,200);
    await db.batch([await app.archiveStatement('documents','id=?',[21],admin),db.prepare('DELETE FROM documents WHERE id=21')]);
    const archivedPaid = await db.prepare("SELECT id FROM trash_items WHERE source_table='documents' AND source_id=21").first();
    const orphan = (await get({clientId:'1'})).data.entries.find(e=>e.description==='Deleted orphan payment');
    assert.equal((await post({action:'deleteEntry',source:'transaction',id:orphan.id,version:orphan.version})).status,200);
    await app.restoreTrash(archivedPaid.id);
    const restored=(await get({clientId:'1'})).data.invoices.find(i=>i.id===21);
    assert.equal(restored.status,'Sent','Missing payments must not be inferred from a stale Paid snapshot');
    assert.equal(restored.remainingCents,2000);
  });

  await test('history/profile/plans/openings support versioned edits and recoverable deletion without changing portal metadata',async()=>{
    state = (await get({clientId:'1'})).data;
    const entry = state.entries.find(e=>e.source==='history'&&!e.isOpening&&e.date);
    const edit = {action:'saveHistory',id:entry.id,version:entry.version,clientId:1,date:'',category:'Corrected category',description:'Original date unknown',debitCents:-200,creditCents:0,reference:'source',paymentMethod:'',isOpening:false};
    assert.equal((await post(edit)).status,200);
    assert.equal((await post(edit)).status,409);
    const changed = (await get({clientId:'1'})).data.entries.find(e=>e.key===entry.key);
    assert.equal(changed.year,2026);
    assert.equal(changed.date,'');
    assert.equal(changed.sourceRow,entry.sourceRow);
    const deleted = await post({action:'deleteEntry',source:'history',id:changed.id,version:changed.version});
    assert.equal(deleted.status,200);
    const archived = await db.prepare("SELECT id FROM trash_items WHERE source_table='client_ledger_history' AND source_id=?").bind(changed.id).first();
    assert.ok(archived);
    await app.restoreTrash(archived.id);
    assert.equal((await get({clientId:'1'})).data.entries.find(e=>e.key===entry.key).debitCents,-200);
    const profile = {action:'saveProfile',clientId:1,version:0,agencyKey:'fmg',status:'hold',activity:'Jewellery',startDate:'2026-01-01',paymentSchedule:'Monthly',monthlyFeeCents:500000,contractStatus:'signed',relationshipStage:'retainer',notes:'Finance only'};
    assert.equal((await post(profile)).status,200);
    assert.equal((await post(profile)).status,409);
    assert.equal((await db.prepare('SELECT lifecycle_status FROM clients WHERE id=1').first()).lifecycle_status,'prospect');
    const plan = {action:'savePlan',clientId:1,year:2026,month:12,amountCents:500000,status:'planned',notes:'Monthly agreement',version:''};
    const planned = await post(plan);
    assert.equal(planned.status,200);
    assert.equal(planned.data.accounts.find(a=>a.clientId===1).annualPlanCents,500000);
    assert.equal((await get({currency:'USD'})).data.totals.annualPlanCents,500000,'Plans stay explicitly EGP and remain visible when the statement currency changes');
    assert.equal((await post(plan)).status,409);
    const currentPlan = planned.data.plans.find(p=>p.month===12);
    const paused = await post({...plan,status:'paused',version:currentPlan.version});
    assert.equal(paused.data.accounts.find(a=>a.clientId===1).annualPlanCents,0);
    const latest = paused.data.plans.find(p=>p.month===12);
    assert.equal((await post({action:'deletePlan',clientId:1,year:2026,month:12,version:latest.version})).status,200);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM trash_items WHERE source_table='client_monthly_retainers'").first()).n,1);
    const opening = {action:'saveOpening',clientId:3,currency:'EGP',date:'2026-01-01',amountCents:-1000,version:''};
    const opened = await post(opening,{clientId:'3'});
    assert.equal(opened.status,200);
    assert.equal(opened.data.accounts.find(a=>a.clientId===3).balanceCents,-1000);
    assert.equal((await post(opening)).status,409);
    const row = opened.data.entries.find(e=>e.isOpening);
    assert.equal((await post({...opening,amountCents:2500,version:row.version},{clientId:'3'})).data.accounts.find(a=>a.clientId===3).openingCents,2500);
    const carried = (await get({year:'2027',clientId:'3'})).data;
    assert.equal(carried.accounts.find(a=>a.clientId===3).openingCents,2500);
    assert.equal((await post({...opening,date:'2027-02-01'}, {year:'2027',clientId:'3'})).status,400,'Opening dates are anchored to January 1');
    const reset = await post({...opening,date:'2027-01-01',amountCents:2500},{year:'2027',clientId:'3'});
    assert.equal(reset.status,200);
    assert.equal(reset.data.accounts.find(a=>a.clientId===3).balanceCents,2500,'Explicit opening replaces automatic carry rather than doubling it');
    assert.equal(reset.data.entries[0].balanceCents,2500);
    const february = (await get({year:'2027',month:'2',clientId:'3'})).data;
    assert.equal(february.accounts.find(a=>a.clientId===3).openingCents,2500);
    assert.equal(february.openingEntry.date,'2027-01-01','Opening edit metadata remains available outside January');
    assert.equal(february.openingEntry.version,'0');
    assert.equal((await get({year:'2028',clientId:'3'})).data.accounts.find(a=>a.clientId===3).openingCents,2500);
    const before = (await get({clientId:'1'})).data.accounts.find(a=>a.clientId===1).balanceCents;
    const invoiceSnapshot=(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results;
    const exclusionsSnapshot=(await db.prepare('SELECT * FROM client_ledger_invoice_exclusions ORDER BY document_id').all()).results;
    globalThis.ledgerSession={...admin,isAdmin:false,permissions:['finance','invoices','all_data']};
    const financeView=await get({clientId:'1'});
    assert.equal(financeView.status,200);assert.equal(financeView.data.canManageInvoicePosting,false);
    for(const include of [true,false]){
      const denied=await post({action:'includeInvoice',id:1,include});
      assert.equal(denied.status,403);assert.match(denied.data.error,/administrator/);
      assert.deepEqual((await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,invoiceSnapshot);
      assert.deepEqual((await db.prepare('SELECT * FROM client_ledger_invoice_exclusions ORDER BY document_id').all()).results,exclusionsSnapshot);
      assert.equal((await get({clientId:'1'})).data.accounts.find(a=>a.clientId===1).balanceCents,before);
    }
    globalThis.ledgerSession={...admin,preview:true};
    assert.equal((await get({clientId:'1'})).data.canManageInvoicePosting,false);
    assert.equal((await post({action:'includeInvoice',id:1,include:true})).status,403);
    globalThis.ledgerSession=admin;
    assert.equal((await get({clientId:'1'})).data.canManageInvoicePosting,true);
    const included = await post({action:'includeInvoice',id:1,include:true});
    assert.equal(included.status,200);assert.equal(included.data.canManageInvoicePosting,true);
    assert.equal(included.data.accounts.find(a=>a.clientId===1).balanceCents,before+8000);
    assert.equal((await post({action:'includeInvoice',id:1,include:false})).data.accounts.find(a=>a.clientId===1).balanceCents,before);
  });
});
