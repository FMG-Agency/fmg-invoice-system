import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,readdir} from 'node:fs/promises';

test('ledger descriptions follow document titles and can be customized without changing financial sources',async t=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:`export {POST as authenticate} from './app/api/auth/route';
    export {POST as accountView} from './app/api/account-view/route';
    export {GET as stateGET} from './app/api/state/route';
    export {GET as ledgerGET,POST as ledgerPOST} from './app/api/client-ledger/route';
    export {GET as portalGET} from './app/api/client-portal/route';
    export {POST as treasuryPOST} from './app/api/treasury/route';
    export {clientStatementReport} from './app/lib/finance-reports';
    export {ensureClientLedgerDescriptions} from './app/lib/client-ledger-description';
    export {database,closeTestDatabase} from './app/lib/database';`,resolveDir:process.cwd()},outfile:'work/client-ledger-description-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-services',setup(b){
    b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export async function put(){return {url:'fixture'}}export async function del(){}export async function get(){return null}"}));
    b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeTestDatabase(){client?.close();client=null;}\n',loader:'ts'}));
  }}]});
  const app=await import('../work/client-ledger-description-test.mjs'),db=app.database;t.after(()=>app.closeTestDatabase());
  for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(s=>s.trim()))await db.prepare(sql).run();
  const req=(url,cookie='',body,headers={})=>new Request('https://fixture.test'+url,{method:body===undefined?'GET':'POST',headers:{cookie,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const password='IsolatedDescriptionFixture123';
  const setup=await app.authenticate(req('/api/auth','',{action:'setup',username:'description-admin',password}));assert.equal(setup.status,201);const adminCookie=setup.headers.get('set-cookie').split(';')[0];
  // Upgrade a real legacy table in place without losing existing name overrides.
  await db.prepare(`CREATE TABLE client_ledger_descriptions(source TEXT NOT NULL,source_id INTEGER NOT NULL,source_identity TEXT NOT NULL,client_id INTEGER NOT NULL,source_created_at TEXT NOT NULL,source_key TEXT NOT NULL,description TEXT,version INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(source,source_id,source_identity,client_id,source_created_at,source_key))`).run();
  await db.prepare("INSERT INTO client_ledger_descriptions VALUES('invoice',9999,'legacy-source',1,'2026-01-01','LEGACY-MG9999','Existing legacy name',3)").run();
  await app.ensureClientLedgerDescriptions();
  assert.deepEqual(await db.prepare('SELECT description,category,version FROM client_ledger_descriptions WHERE source_id=9999').first(),{description:'Existing legacy name',category:null,version:3});
  await Promise.all([app.ensureClientLedgerDescriptions(),app.ensureClientLedgerDescriptions()]);
  assert.deepEqual(await db.prepare('SELECT description,category,version FROM client_ledger_descriptions WHERE source_id=9999').first(),{description:'Existing legacy name',category:null,version:3},'Repeated initialization preserves legacy labels and their revisions');
  const initial=await app.stateGET(req('/api/state',adminCookie));assert.equal(initial.status,200,await initial.clone().text());const initialized=await initial.json();
  await db.prepare("INSERT INTO clients(id,name,company_name,owner_name,phone,email,address,notes,lifecycle_status) VALUES(1,'Description brand','Description brand','Owner','','','','','active'),(2,'Other brand','Other brand','Owner','','','','','active')").run();
  const template=await db.prepare('SELECT password_hash,password_salt,password_iterations FROM auth_users WHERE id=1').first();
  const fixtures=[[2,'description-finance','Finance',null,['finance']],[3,'description-staff','Team Member',null,['clients']],[4,'description-owner','Client Owner',1,['client_portal']],[5,'description-marketing','Client Marketing',1,['client_portal']]];
  for(const [id,username,role,clientId,permissions] of fixtures)await db.prepare('INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,active,permissions_json,client_id) VALUES(?,?,?,?,?,?,?,0,1,?,?)').bind(id,username,username,role,template.password_hash,template.password_salt,template.password_iterations,JSON.stringify(permissions),clientId).run();
  const cookies={};
  for(const [,username,,clientId] of fixtures){const response=await app.authenticate(req('/api/auth','',{action:'login',username,password,accountType:clientId===null?'team':'client'}));assert.equal(response.status,200);cookies[username]=response.headers.get('set-cookie').split(';')[0];}
  const mg=initialized.categories.find(c=>c.name==='Media Guide'),other=initialized.categories.find(c=>c.id!==mg.id);
  const addInvoice=async({id,categoryId=mg.id,items=[],project='',status='Sent',code=`Description-MG${id}`,createdAt=`2026-12-01 10:00:${String(id).padStart(2,'0')}`})=>db.prepare(`INSERT INTO documents(id,type,company_key,generated_code,client_id,category_id,date,valid_until,prepared_by,currency,project,status,items_json,subtotal,discount,tax,total,payment_terms,notes_exclusions,pdf_key,created_by_user_id,created_by_name,created_at) VALUES(?,'invoice','fmg',?,1,?,'2026-12-01','','Finance','EGP',?,?,?,100,0,0,100,'','','',1,'Source author',?)`).bind(id,code,categoryId,project,status,JSON.stringify(items),createdAt).run();
  const bundleItems=[{id:'b1',kind:'package',description:'Product photography',qty:1,unitPrice:70},{id:'a1',kind:'addon',parentBundleId:'b1',description:'Extra video add-on',qty:1,unitPrice:10},{id:'b2',kind:'package',description:'Lifestyle collection',qty:1,unitPrice:20},{id:'c1',kind:'custom',description:'Extra custom resource',qty:1,unitPrice:0}];
  await addInvoice({id:10,items:bundleItems,project:'Media Guide · WO-0010'});
  await addInvoice({id:11,categoryId:other.id,items:[{id:'service',kind:'custom',description:'Website monthly support',qty:1,unitPrice:100}],project:'This project is only a fallback'});
  await addInvoice({id:12,categoryId:other.id,project:'Brand launch project'});
  await addInvoice({id:13,categoryId:other.id,code:'Fallback-AF0013'});
  await addInvoice({id:14,items:[{id:'paid',kind:'package',description:'Paid package',qty:1,unitPrice:100}],status:'Paid'});
  await addInvoice({id:15,items:bundleItems,status:'Draft'});
  await addInvoice({id:16,items:bundleItems,status:'Rejected'});
  await addInvoice({id:17,items:bundleItems});await db.prepare("INSERT INTO client_ledger_invoice_exclusions SELECT id,created_at,'Imported baseline' FROM documents WHERE id=17").run();
  await addInvoice({id:18,categoryId:other.id,items:[{id:'p1',kind:'package',description:'Website package',qty:1,unitPrice:90},{id:'s1',kind:'custom',description:'Domain renewal',qty:1,unitPrice:10},{id:'a1',kind:'addon',description:'Excluded add-on',qty:1,unitPrice:0}]});
  await addInvoice({id:19,categoryId:other.id,project:'Malformed legacy project'});await db.prepare("UPDATE documents SET items_json='not-json' WHERE id=19").run();
  await addInvoice({id:20,items:[{id:'legacy',description:'Legacy photography title',qty:1,unitPrice:100}]});
  const ledger=async(cookie=adminCookie,clientId=1)=>{const response=await app.ledgerGET(req(`/api/client-ledger?year=2026&currency=EGP&clientId=${clientId}`,cookie));assert.equal(response.status,200,await response.clone().text());return response.json();};
  const post=async(body,cookie=adminCookie,headers={})=>{const response=await app.ledgerPOST(req('/api/client-ledger?year=2026&currency=EGP&clientId=1',cookie,body,headers));return {status:response.status,data:await response.json()};};
  const find=(state,source,id)=>state.entries.find(entry=>entry.source===source&&entry.id===id);
  let state=await ledger();
  assert.equal(find(state,'invoice',10).description,'Product photography + Lifestyle collection');assert.ok(!find(state,'invoice',10).description.includes('Extra video'));
  assert.equal(find(state,'invoice',11).description,'Website monthly support');assert.equal(find(state,'invoice',12).description,'Brand launch project');assert.equal(find(state,'invoice',13).description,'Fallback-AF0013');
  assert.equal(find(state,'invoice',18).description,'Website package + Domain renewal','Non-MG invoices include both package and custom service titles');
  assert.equal(find(state,'invoice',19).description,'Malformed legacy project');assert.equal(find(state,'invoice',20).description,'Legacy photography title','Legacy items without kind still provide useful titles');
  assert.equal(find(state,'invoice',10).reference,'Description-MG10','The invoice serial stays available as its reference');
  for(const id of [15,16,17]){
    assert.equal(find(state,'invoice',id),undefined,'Unposted/excluded invoices do not gain an account line from description editing');
    assert.notEqual((await post({action:'saveEntryDescription',source:'invoice',id,clientId:1,version:'unposted',description:'Must not create a ledger row'})).status,200);
  }
  const amountSnapshot=state.entries.map(({key,debitCents,creditCents,balanceCents})=>({key,debitCents,creditCents,balanceCents}));
  const financialSnapshot=async()=>({documents:(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,transactions:(await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results});
  const sourcesBefore=await financialSnapshot();
  const action=(entry,description,clientId=1)=>({action:'saveEntryDescription',source:entry.source,id:entry.id,clientId,version:entry.descriptionVersion,description});
  const invoiceEntry=find(state,'invoice',10);assert.equal(invoiceEntry.descriptionEditable,true);assert.equal(invoiceEntry.defaultDescription,invoiceEntry.description);assert.ok(typeof invoiceEntry.descriptionVersion==='string');
  const customLabel='تصوير منتجات ديسمبر\nجلسة المجموعة الجديدة';
  const saved=await post(action(invoiceEntry,customLabel),cookies['description-finance']);assert.equal(saved.status,200,JSON.stringify(saved.data));state=saved.data;
  const customized=find(state,'invoice',10);assert.equal(customized.description,customLabel);assert.equal(customized.descriptionOverride,true);assert.equal(customized.defaultDescription,'Product photography + Lifestyle collection');
  assert.deepEqual(await financialSnapshot(),sourcesBefore,'A statement label never edits invoice/source fields, totals, code or payment records');
  assert.deepEqual(state.entries.map(({key,debitCents,creditCents,balanceCents})=>({key,debitCents,creditCents,balanceCents})),amountSnapshot);assert.equal(state.entries.length,amountSnapshot.length);
  assert.equal((await post(action(invoiceEntry,'Stale edit'))).status,409);
  const concurrent=await Promise.all([post(action(customized,'First concurrent label')),post(action(customized,'Second concurrent label'))]);assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
  state=await ledger();const winner=find(state,'invoice',10);assert.ok(['First concurrent label','Second concurrent label'].includes(winner.description));
  assert.equal((await post(action(winner,customLabel))).status,200);
  state=await ledger();
  const portalResponse=await app.portalGET(req('/api/client-portal?clientId=1&year=2026',cookies['description-owner']));assert.equal(portalResponse.status,200);const portal=await portalResponse.json();
  assert.equal(portal.financials.accounts.find(a=>a.currency==='EGP').entries.find(e=>e.key==='invoice:10').description,customLabel);
  const report=app.clientStatementReport(state.accounts.find(a=>a.clientId===1),state.entries,{year:2026,periodLabel:'2026',currency:'EGP'});assert.equal(report.rows.find(row=>row.reference==='Description-MG10').description,customLabel,'PDF/Excel report input consumes the same canonical label');
  await db.prepare('UPDATE documents SET items_json=? WHERE id=10').bind(JSON.stringify([{id:'changed',kind:'package',description:'Updated source package',qty:1,unitPrice:100}])).run();
  state=await ledger();assert.equal(find(state,'invoice',10).description,customLabel,'An explicit statement label survives edits to the source invoice');assert.equal(find(state,'invoice',10).defaultDescription,'Updated source package');
  const beforeReset=find(state,'invoice',10);
  const reset=await post(action(beforeReset,null));assert.equal(reset.status,200);assert.equal(find(reset.data,'invoice',10).description,'Updated source package');assert.equal(find(reset.data,'invoice',10).descriptionOverride,false);
  assert.equal((await post(action(beforeReset,'Resurrecting a reset label'))).status,409,'Reset keeps a revision so stale requests cannot restore a discarded override');
  const paidLabel=await post({...action(find(await ledger(),'invoice',14),'Paid project custom label'),category:'Paid project category'});assert.equal(paidLabel.status,200);assert.ok(paidLabel.data.entries.filter(e=>e.documentId===14).every(e=>e.description.includes('Paid project custom label')),'The inferred settlement uses the resolved invoice label too');
  const inferred=paidLabel.data.entries.find(e=>e.documentId===14&&e.source==='inferred-payment');assert.ok(!inferred.descriptionEditable,'Synthetic payments do not offer an independent source edit');
  assert.equal(inferred.category,'Payment');assert.equal(inferred.categoryOverride,false);assert.equal(inferred.defaultCategory,undefined,'Inferred payments must not inherit the invoice display classification');

  // The Treasury remains authoritative for values, while the account label is independent.
  let response=await app.treasuryPOST(req('/api/treasury',adminCookie,{action:'opening',month:'2026-12',version:0,amountCents:0}));assert.equal(response.status,200);let cashbook=await response.json();
  const income=cashbook.categories.find(c=>c.kind==='income');
  const cash={action:'save',id:crypto.randomUUID(),editing:false,month:'2026-12',date:'2026-12-10',kind:'income',categoryId:income.id,subcategoryId:cashbook.subcategories.find(c=>c.categoryId===income.id).id,methodId:cashbook.methods[0].id,amountCents:2500,description:'Original cashbook description',party:'',reference:'TR-1',clientId:1,workOrderId:null,postToClientAccount:true};
  const cashSave=async(body)=>{const result=await app.treasuryPOST(req('/api/treasury',adminCookie,{...body,version:cashbook.version}));assert.equal(result.status,200,await result.clone().text());cashbook=await result.json();};
  await cashSave(cash);
  const cashSource=await db.prepare('SELECT id FROM client_financial_transactions WHERE source_key=?').bind('treasury-payment:'+cash.id).first();
  state=await ledger();const cashEntry=find(state,'transaction',cashSource.id);assert.equal(cashEntry.descriptionEditable,true);assert.equal(cashEntry.editable,false,'Amount editing remains restricted to Treasury');
  const cashBefore=(await db.prepare('SELECT * FROM treasury_entries WHERE id=?').bind(cash.id).first());const transactionBefore=(await db.prepare('SELECT * FROM client_financial_transactions WHERE id=?').bind(cashSource.id).first());
  const cashCustom=await post({...action(cashEntry,'دفعة شهر ديسمبر'),category:'Monthly client payments'});assert.equal(cashCustom.status,200);assert.equal(find(cashCustom.data,'transaction',cashSource.id).description,'دفعة شهر ديسمبر');assert.equal(find(cashCustom.data,'transaction',cashSource.id).category,'Monthly client payments');
  assert.deepEqual(await db.prepare('SELECT * FROM treasury_entries WHERE id=?').bind(cash.id).first(),cashBefore);assert.deepEqual(await db.prepare('SELECT * FROM client_financial_transactions WHERE id=?').bind(cashSource.id).first(),transactionBefore);
  await cashSave({...cash,editing:true,amountCents:-2500,description:'Changed source description'});
  state=await ledger();assert.equal(find(state,'transaction',cashSource.id).description,'دفعة شهر ديسمبر');assert.equal(find(state,'transaction',cashSource.id).creditCents,-2500);assert.equal(find(state,'transaction',cashSource.id).defaultDescription,'Changed source description');assert.equal(find(state,'transaction',cashSource.id).category,'Monthly client payments');assert.equal(find(state,'transaction',cashSource.id).defaultCategory,'تسوية');
  await cashSave({...cash,editing:true,amountCents:3500,description:'Changed source description'});assert.equal(find(await ledger(),'transaction',cashSource.id).description,'دفعة شهر ديسمبر');
  // Reassigning a receipt cannot carry a client's private statement label to another client.
  await cashSave({...cash,editing:true,clientId:2,amountCents:3500,description:'Receipt moved to another client'});
  assert.equal(find(await ledger(),'transaction',cashSource.id),undefined);const moved=find(await ledger(adminCookie,2),'transaction',cashSource.id);assert.equal(moved.description,'Receipt moved to another client');assert.ok(!moved.descriptionOverride);assert.equal(moved.category,'');assert.equal(moved.categoryOverride,false,'A previous client classification cannot follow an ordinary source reassignment');
  assert.notEqual((await post(action(cashEntry,'Leaking stale client label'))).status,200);
  const movedLabel=await post(action(moved,'Second client label',2));assert.equal(movedLabel.status,200);
  await cashSave({action:'delete',month:'2026-12',id:cash.id});assert.equal(find(await ledger(adminCookie,2),'transaction',cashSource.id),undefined);
  assert.ok([404,409].includes((await post(action(moved,'Deleted source label',2))).status));
  // Reused numeric IDs belong to a new source identity, even with the same timestamp/code.
  state=await ledger();const recycled=find(state,'invoice',11);assert.equal((await post({...action(recycled,'Old invoice private label'),category:'Old private class'})).status,200);
  const oldInvoice=await db.prepare('SELECT generated_code,created_at FROM documents WHERE id=11').first();await db.prepare('DELETE FROM documents WHERE id=11').run();
  await addInvoice({id:11,categoryId:other.id,items:[{id:'new',kind:'custom',description:'Replacement invoice title',qty:1,unitPrice:100}],code:oldInvoice.generated_code,createdAt:oldInvoice.created_at});
  const replacement=find(await ledger(),'invoice',11);assert.equal(replacement.description,'Replacement invoice title');assert.ok(!replacement.descriptionOverride);assert.equal(replacement.category,'Invoice');assert.equal(replacement.categoryOverride,false,'Recycled source IDs cannot inherit old classifications');assert.notEqual((await post(action(recycled,'Stale recycled label'))).status,200);

  // A client change between reading the version and writing the override must roll back.
  const raced=find(await ledger(),'invoice',12),originalBatch=db.batch;let reassigned=false;
  db.batch=async statements=>{
    if(!reassigned&&statements.some(statement=>statement.sql.includes('INSERT INTO client_ledger_descriptions'))){reassigned=true;await db.prepare('UPDATE documents SET client_id=2 WHERE id=12').run();}
    return originalBatch.call(db,statements);
  };
  try{assert.equal((await post(action(raced,'Must not follow the moved client'))).status,409);}finally{db.batch=originalBatch;}
  assert.equal(reassigned,true);assert.equal(find(await ledger(),'invoice',12),undefined);assert.equal(find(await ledger(adminCookie,2),'invoice',12).description,'Brand launch project');
  await db.prepare('UPDATE documents SET client_id=1 WHERE id=12').run();

  // Real auth/session checks reject clients, staff without Finance, and account preview writes.
  const secureEntry=find(await ledger(),'invoice',10),safeSources=await financialSnapshot();
  const preview=await app.accountView(req('/api/account-view',adminCookie,{userId:2}));assert.equal(preview.status,200);const previewCookie=adminCookie+'; '+preview.headers.get('set-cookie').split(';')[0];
  for(const cookie of [cookies['description-owner'],cookies['description-marketing'],cookies['description-staff']])assert.equal((await post(action(secureEntry,'Forbidden label'),cookie)).status,403);
  assert.ok([401,403].includes((await post(action(secureEntry,'Forbidden preview label'),previewCookie)).status),'Account preview never receives a writable session');
  assert.equal((await post(action(secureEntry,'Anonymous label'),'')).status,401);
  assert.equal((await post(action(secureEntry,'Cross-origin label'),adminCookie,{origin:'https://other.invalid'})).status,403);
  assert.notEqual((await post(action(secureEntry,'Wrong client',2))).status,200);
  for(const description of ['', '   ', 'x'.repeat(2001)])assert.equal((await post(action(secureEntry,description))).status,400);
  assert.deepEqual(await financialSnapshot(),safeSources);assert.equal(find(await ledger(),'invoice',10).description,secureEntry.description);

  await t.test('invoice category labels are independent of descriptions and never alter the financial source',async()=>{
    const initial=find(await ledger(),'invoice',10),sourceSnapshot=await financialSnapshot();
    const balanceSnapshot=(await ledger()).entries.map(({key,debitCents,creditCents,balanceCents})=>({key,debitCents,creditCents,balanceCents}));
    assert.equal(initial.category,'Invoice');assert.equal(initial.defaultCategory,'Invoice');assert.equal(initial.categoryOverride,false);
    const categorySave=async(entry,description,category,cookie=adminCookie)=>post({...action(entry,description),category},cookie);
    let response=await categorySave(initial,'Display name for this invoice','  Shooting fees  ',cookies['description-finance']);
    assert.equal(response.status,200,JSON.stringify(response.data));
    let current=find(await ledger(),'invoice',10);
    assert.equal(current.category,'Shooting fees');assert.equal(current.defaultCategory,'Invoice');assert.equal(current.categoryOverride,true);
    assert.equal(current.description,'Display name for this invoice');assert.equal(current.sourceLabel,initial.sourceLabel);assert.equal(current.source,initial.source);
    const portalResponse=await app.portalGET(req('/api/client-portal?clientId=1&year=2026',cookies['description-owner']));assert.equal(portalResponse.status,200);
    const portalLine=(await portalResponse.json()).financials.accounts.find(a=>a.currency==='EGP').entries.find(e=>e.key===current.key);
    assert.equal(portalLine.category,'Shooting fees');
    const reportState=await ledger();
    const categoryReport=app.clientStatementReport(reportState.accounts.find(a=>a.clientId===1),reportState.entries,{year:2026,periodLabel:'2026',currency:'EGP'});
    assert.equal(categoryReport.rows.find(row=>row.reference==='Description-MG10').category,'Shooting fees\nInvoice');

    // Old clients omit category; changing or clearing the name must preserve its classification.
    response=await post(action(current,'Renamed independently'));assert.equal(response.status,200);
    current=find(await ledger(),'invoice',10);assert.equal(current.category,'Shooting fees');assert.equal(current.description,'Renamed independently');
    response=await post(action(current,null));assert.equal(response.status,200);
    current=find(await ledger(),'invoice',10);assert.equal(current.description,current.defaultDescription);assert.equal(current.descriptionOverride,false);assert.equal(current.category,'Shooting fees');
    response=await categorySave(current,'Preserved custom name',null);assert.equal(response.status,200);
    current=find(await ledger(),'invoice',10);assert.equal(current.category,'Invoice');assert.equal(current.categoryOverride,false);assert.equal(current.description,'Preserved custom name');
    response=await categorySave(current,current.description,'Agency services');assert.equal(response.status,200);
    const stale=current;current=find(await ledger(),'invoice',10);
    assert.equal((await categorySave(stale,'Stale description','Stale category')).status,409,'Category changes invalidate the shared display revision');
    const parallel=await Promise.all([categorySave(current,current.description,'First class'),categorySave(current,current.description,'Second class')]);
    assert.deepEqual(parallel.map(row=>row.status).sort(),[200,409]);
    current=find(await ledger(),'invoice',10);assert.ok(['First class','Second class'].includes(current.category));
    const beforeReset=current;
    response=await categorySave(current,current.description,null);assert.equal(response.status,200);
    current=find(await ledger(),'invoice',10);assert.equal(current.category,'Invoice');assert.equal(current.categoryOverride,false);
    assert.equal((await categorySave(beforeReset,beforeReset.description,'Resurrecting a reset category')).status,409);
    for(const category of ['', '   ', 'x'.repeat(201)])assert.equal((await categorySave(current,current.description,category)).status,400);
    assert.notEqual((await post({...action(current,current.description,2),category:'Wrong client class'})).status,200);
    for(const cookie of [cookies['description-owner'],cookies['description-staff'],previewCookie])assert.ok([401,403].includes((await categorySave(current,current.description,'Forbidden class',cookie)).status));
    assert.deepEqual(await financialSnapshot(),sourceSnapshot,'Display categories do not modify invoice type, category ID, value or payment records');
    assert.deepEqual((await ledger()).entries.map(({key,debitCents,creditCents,balanceCents})=>({key,debitCents,creditCents,balanceCents})),balanceSnapshot);
  });
});
