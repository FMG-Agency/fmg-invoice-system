import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,readdir} from 'node:fs/promises';

test('client portal exposes own invoices and the canonical finance statement only to Owner and Finance roles',async t=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:`export {POST as authenticate} from './app/api/auth/route';
    export {GET as portalGET,POST as portalPOST} from './app/api/client-portal/route';
    export {GET as stateGET,POST as statePOST} from './app/api/state/route';
    export {GET as ledgerGET,POST as ledgerPOST} from './app/api/client-ledger/route';
    export {GET as treasuryGET,POST as treasuryPOST} from './app/api/treasury/route';
    export {GET as pdfGET} from './app/api/pdf/[id]/route';
    export {database,closeTestDatabase} from './app/lib/database';export {getClientLedgerState,mutateClientLedger} from './app/lib/client-ledger';
    export {ensureClientPortalDatabase} from './app/lib/client-portal';export {getSession} from './app/lib/auth-server';`,resolveDir:process.cwd()},outfile:'work/client-portal-finance-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-external-services',setup(b){
    b.onResolve({filter:/server-document-pdf$/},()=>({path:'pdf',namespace:'fixture'}));
    b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'fixture'}));
    b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeTestDatabase(){client?.close();client=null;}\n',loader:'ts'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='pdf'?`export async function renderSavedDocumentPdf(id){(globalThis.portalRenderedIds??=[]).push(id);return new Uint8Array([37,80,68,70]);}`:`export async function put(){return {url:'fixture'}}export async function del(){}export async function get(){return null}` }));
  }}]});
  const app=await import('../work/client-portal-finance-test.mjs'),db=app.database;
  t.after(()=>app.closeTestDatabase());
  for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(s=>s.trim()))await db.prepare(sql).run();
  const req=(url,cookie='',body)=>new Request('https://fixture.test'+url,{method:body===undefined?'GET':'POST',headers:{cookie,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const credentials={username:'portal-admin',password:'IsolatedFixturePassword123'};
  const setup=await app.authenticate(req('/api/auth','',{action:'setup',...credentials}));assert.equal(setup.status,201);
  const adminCookie=setup.headers.get('set-cookie').split(';')[0];
  const initial=await app.stateGET(req('/api/state',adminCookie));assert.equal(initial.status,200,await initial.clone().text());
  await db.prepare("INSERT INTO clients(id,name,company_name,owner_name,phone,email,address,notes,lifecycle_status) VALUES(1,'Portal Brand','Portal Brand','Owner','','','','INTERNAL CLIENT NOTE','active'),(2,'OTHER BRAND SECRET','OTHER BRAND SECRET','Other','','','','OTHER PRIVATE NOTE','active')").run();
  const authTemplate=await db.prepare('SELECT password_hash,password_salt,password_iterations FROM auth_users WHERE id=1').first();
  for(const [id,username,role,clientId] of [[2,'portal-owner','Client Owner',1],[3,'portal-finance','Client Finance',1],[4,'portal-marketing','Client Marketing',1],[5,'other-owner','Client Owner',2],[6,'legacy-portal','Client Portal',1],[7,'portal-planner','Account Manager',null]]){
    await db.prepare("INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,active,permissions_json,client_id) VALUES(?,?,?,?,?,?,?,0,1,'[\"client_portal\"]',?)").bind(id,username,username,role,authTemplate.password_hash,authTemplate.password_salt,authTemplate.password_iterations,clientId).run();
  }
  const cookies={};
  for(const username of ['portal-owner','portal-finance','portal-marketing','other-owner','legacy-portal']){
    const response=await app.authenticate(req('/api/auth','',{action:'login',username,password:credentials.password,accountType:'client'}));assert.equal(response.status,200,await response.clone().text());cookies[username]=response.headers.get('set-cookie').split(';')[0];
  }
  const admin=await app.getSession(req('/api/state',adminCookie));
  await app.ensureClientPortalDatabase();
  await db.prepare('INSERT INTO portal_client_managers(client_id,manager_id) VALUES(1,7)').run();
  const plannerLogin=await app.authenticate(req('/api/auth','',{action:'login',username:'portal-planner',password:credentials.password,accountType:'team'}));assert.equal(plannerLogin.status,200);
  const plannerCookie=plannerLogin.headers.get('set-cookie').split(';')[0];
  await db.prepare("INSERT INTO client_portal_plans(client_id,year,month,part,title,url,notes,published,created_by) VALUES(1,2026,12,1,'Public plan','https://example.com/plan','Client note',1,1),(1,2026,12,2,'PRIVATE DRAFT PLAN','https://example.com/private','PRIVATE PLAN NOTE',0,1),(2,2033,1,1,'OTHER PLAN SECRET','https://example.com/other','Other note',1,1)").run();
  const category=await db.prepare('SELECT id FROM categories ORDER BY id LIMIT 1').first();
  const invoices=[];
  const addDocument=async({id,clientId=1,type='invoice',status='Sent',amount=100,currency='EGP',date='2026-12-10',code=`CLIENT-INV-${id}`})=>{
    await db.prepare(`INSERT INTO documents(id,type,company_key,generated_code,client_id,category_id,date,valid_until,prepared_by,currency,project,status,items_json,subtotal,discount,tax,total,payment_terms,notes_exclusions,pdf_key,created_by_user_id,created_by_name) VALUES(?,?,'fmg',?,?,?,?,'','Finance',?,'Fixture',?,'[]',?,0,0,?,'','','',1,'INTERNAL AUTHOR')`).bind(id,type,code,clientId,category.id,date,currency,status,amount,amount).run();
    if(type==='invoice'&&clientId===1)invoices.push(id);
  };
  for(const [id,status,amount] of [[10,'Draft',999],[11,'Rejected',777],[12,'Sent',100],[13,'Approved',200],[14,'Paid',25],[15,'Partially paid',50],[16,'Sent',500]])await addDocument({id,status,amount});
  await addDocument({id:17,type:'quotation',amount:999});
  await addDocument({id:18,clientId:2,currency:'JPY',amount:9000,code:'OTHER-INVOICE-SECRET',date:'2033-02-02'});
  await addDocument({id:19,date:'2025-12-01',status:'Draft',amount:45});
  await addDocument({id:20,amount:9999,code:'DELETED-INVOICE-SECRET'});await db.prepare('DELETE FROM documents WHERE id=20').run();
  invoices.splice(invoices.indexOf(20),1);
  await db.prepare("INSERT INTO client_ledger_invoice_exclusions SELECT id,created_at,'Included in imported baseline' FROM documents WHERE id=16").run();
  await db.prepare("INSERT INTO client_ledger_profiles(client_id,agency_key,status,notes,monthly_fee_cents) VALUES(1,'fmg','active','INTERNAL PROFILE SECRET',123456),(2,'fmg','active','OTHER PROFILE SECRET',999999)").run();
  const history=[
    [1,'2025-01-01',2025,'EGP',10000,0,1,'Prior opening'],[1,'2025-02-01',2025,'EGP',5000,0,0,'Prior charge'],
    [1,'2026-01-01',2026,'EGP',20000,0,1,'Workbook opening'],[1,'2026-02-01',2026,'EGP',10000,3000,0,'Imported invoice and receipt'],
    [1,'',2026,'EGP',0,-500,0,'Undated credit correction'],[1,'2026-01-01',2026,'EUR',0,0,1,'Zero balance'],
    [1,'2027-01-01',2027,'EGP',7000,0,1,'New year opening'],[2,'2033-01-01',2033,'JPY',999999,0,1,'OTHER HISTORY SECRET'],
  ];
  for(const [index,row] of history.entries())await db.prepare("INSERT INTO client_ledger_history(client_id,date,reporting_year,currency,debit_cents,credit_cents,is_opening,description,category,source_key,source_file,source_sheet,source_row) VALUES(?,?,?,?,?,?,?,?, 'Agency fees',?,'INTERNAL WORKBOOK.xlsx','PRIVATE SOURCE SHEET',?)").bind(...row,'portal-fixture:'+index,index+1).run();
  const movement={action:'saveTransaction',clientId:1,documentId:null,currency:'EGP',date:'2026-12-20',category:'Account movement',description:'Payment',paymentMethod:'InstaPay',reference:'Receipt'};
  for(const [type,amountCents,currency] of [['payment',4000,'EGP'],['credit',-1000,'EGP'],['charge',-500,'EGP'],['payment',5000,'USD']])await app.mutateClientLedger({...movement,requestId:crypto.randomUUID(),type,amountCents,currency},admin);
  let treasury=await app.treasuryPOST(req('/api/treasury',adminCookie,{action:'opening',month:'2026-12',version:0,amountCents:0}));assert.equal(treasury.status,200);let cashbook=await treasury.json();
  const income=cashbook.categories.find(c=>c.kind==='income');
  const cashMovement={action:'save',id:crypto.randomUUID(),editing:false,month:'2026-12',date:'2026-12-21',kind:'income',categoryId:income.id,subcategoryId:cashbook.subcategories.find(c=>c.categoryId===income.id).id,methodId:cashbook.methods[0].id,amountCents:2000,description:'Treasury receipt',party:'',reference:'Cashbook reference',clientId:1,workOrderId:null,postToClientAccount:true};
  treasury=await app.treasuryPOST(req('/api/treasury',adminCookie,{...cashMovement,version:cashbook.version}));assert.equal(treasury.status,200);cashbook=await treasury.json();
  const portal=async(cookie=cookies['portal-owner'],year=2026,clientId=1)=>{const response=await app.portalGET(req(`/api/client-portal?year=${year}&clientId=${clientId}`,cookie));assert.equal(response.status,200,await response.clone().text());return response.json();};
  const entryFields=['key','date','description','category','debitCents','creditCents','balanceCents','isOpening','reference','paymentMethod','documentId'];
  const assertCanonical=async(view,year=2026)=>{
    assert.equal(view.financials.year,year);
    for(const account of view.financials.accounts){
      const canonical=await app.getClientLedgerState({year,month:null,currency:account.currency,clientId:1});const expected=canonical.accounts.find(c=>c.clientId===1);
      for(const field of ['openingCents','debitCents','creditCents','balanceCents'])assert.equal(account[field],expected[field],account.currency+' '+field);
      assert.deepEqual(account.entries,canonical.entries.map(e=>Object.fromEntries(entryFields.map(key=>[key,e[key]]))),account.currency+' statement rows must match Finance exactly');
      assert.deepEqual(Object.keys(account).sort(),['currency','openingCents','debitCents','creditCents','balanceCents','entries'].sort(),'No internal finance profile/audit fields in account DTO');
    }
  };
  for(const username of ['portal-owner','portal-finance','legacy-portal']){
    const view=await portal(cookies[username]);await assertCanonical(view);
    assert.deepEqual(view.invoices.map(d=>d.id).sort((a,b)=>a-b),invoices.sort((a,b)=>a-b),'All own invoice statuses and years are visible, without deleted or foreign invoices');
    assert.equal(view.invoices.find(d=>d.id===10).ledgerPosted,false);assert.equal(view.invoices.find(d=>d.id===16).ledgerExcluded,true);
    assert.equal(view.invoices.find(d=>d.id===12).ledgerPosted,true);
    assert.deepEqual(view.financials.accounts.map(a=>a.currency).sort(),['EGP','EUR','USD']);
    assert.equal(view.financials.accounts.find(a=>a.currency==='EGP').openingCents,20000);assert.equal(view.financials.accounts.find(a=>a.currency==='EGP').balanceCents,57000,'Draft, rejected and baseline-excluded invoices do not inflate the imported account balance');assert.equal(view.financials.accounts.find(a=>a.currency==='USD').balanceCents,-5000);assert.equal(view.financials.accounts.find(a=>a.currency==='EUR').balanceCents,0);
    assert.equal(view.client.id,1);assert.deepEqual(view.clients,[]);assert.equal(view.client.notes,'');assert.equal(view.client.monthlyFee,0);
    const serialized=JSON.stringify(view);for(const secret of ['OTHER BRAND SECRET','OTHER-INVOICE-SECRET','OTHER HISTORY SECRET','OTHER PLAN SECRET','INTERNAL PROFILE SECRET','INTERNAL WORKBOOK.xlsx','PRIVATE SOURCE SHEET','INTERNAL AUTHOR','PRIVATE DRAFT PLAN','PRIVATE PLAN NOTE','DELETED-INVOICE-SECRET'])assert.ok(!serialized.includes(secret),`Portal must not expose ${secret}`);
    assert.ok(!view.years.includes(2033),'Other client years do not leak');
    assert.deepEqual((await portal(cookies[username],2026,2)).financials,view.financials,'A query parameter cannot switch a client session to another account');
    assert.equal((await portal(cookies[username],2026,2)).client.id,1);
  }
  const resetYear=await portal(cookies['portal-owner'],2027);await assertCanonical(resetYear,2027);assert.equal(resetYear.financials.accounts.find(a=>a.currency==='EGP').openingCents,7000);assert.equal(resetYear.financials.accounts.find(a=>a.currency==='EGP').balanceCents,7000,'A new-year opening resets carry exactly as Finance does');
  const carriedYear=await portal(cookies['portal-owner'],2028);await assertCanonical(carriedYear,2028);assert.equal(carriedYear.financials.accounts.find(a=>a.currency==='EGP').openingCents,7000);assert.equal(carriedYear.financials.accounts.find(a=>a.currency==='EGP').balanceCents,7000,'A later empty year carries the latest opening without re-adding pre-reset history');
  const original=await portal();const originalBalance=original.financials.accounts.find(a=>a.currency==='EGP').balanceCents;
  treasury=await app.treasuryPOST(req('/api/treasury',adminCookie,{...cashMovement,editing:true,amountCents:-2000,version:cashbook.version}));assert.equal(treasury.status,200);cashbook=await treasury.json();
  const corrected=await portal();await assertCanonical(corrected);assert.equal(corrected.financials.accounts.find(a=>a.currency==='EGP').balanceCents,originalBalance+4000);
  assert.ok(corrected.financials.accounts.find(a=>a.currency==='EGP').entries.some(e=>e.description==='Treasury receipt'&&e.creditCents===-2000));
  treasury=await app.treasuryPOST(req('/api/treasury',adminCookie,{action:'delete',month:'2026-12',id:cashMovement.id,version:cashbook.version}));assert.equal(treasury.status,200);
  const deleted=await portal();await assertCanonical(deleted);assert.equal(deleted.financials.accounts.find(a=>a.currency==='EGP').balanceCents,originalBalance+2000);assert.ok(!deleted.financials.accounts.find(a=>a.currency==='EGP').entries.some(e=>e.description==='Treasury receipt'));

  const marketing=await portal(cookies['portal-marketing']);assert.deepEqual(marketing.invoices,[]);assert.equal(marketing.financials,null);assert.deepEqual(marketing.summaries,[]);assert.deepEqual(marketing.plans.map(p=>p.title),['Public plan']);
  const planner=await portal(plannerCookie);assert.equal(planner.financials,null,'An assigned Account Manager without Finance permission cannot read the ledger');assert.deepEqual(planner.clients.map(c=>c.id),[1]);assert.ok(planner.planning);
  const pdf=async(cookie,id)=>app.pdfGET(req('/api/pdf/'+id,cookie),{params:Promise.resolve({id:String(id)})});
  globalThis.portalRenderedIds=[];
  for(const username of ['portal-owner','portal-finance'])for(const id of [10,11,12,14]){const response=await pdf(cookies[username],id);assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'application/pdf');}
  const renderCount=globalThis.portalRenderedIds.length;
  assert.equal((await pdf(cookies['portal-marketing'],10)).status,403);assert.equal((await pdf(cookies['portal-owner'],18)).status,403);assert.equal((await pdf(cookies['portal-finance'],17)).status,403);assert.equal((await pdf(cookies['other-owner'],12)).status,403);assert.equal((await pdf(cookies['portal-owner'],20)).status,404);assert.equal(globalThis.portalRenderedIds.length,renderCount,'Blocked PDFs never reach the renderer');
  assert.equal((await app.portalGET(req('/api/client-portal'))).status,401);assert.equal((await pdf('',12)).status,401);
  const beforeMutation=(await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results;
  const forbiddenRequests=[
    [app.ledgerPOST,'/api/client-ledger?year=2026&clientId=1',{...movement,requestId:crypto.randomUUID(),type:'payment',amountCents:10000}],
    [app.treasuryPOST,'/api/treasury',{...cashMovement,id:crypto.randomUUID(),version:999}],
    [app.portalPOST,'/api/client-portal',{action:'manager',clientId:1,year:2026,managerId:1}],
    [app.statePOST,'/api/state',{action:'sendInvoiceToLedger',id:10,version:'forged'}],
  ];
  for(const cookie of Object.values(cookies)){
    for(const [handler,url,body] of forbiddenRequests)assert.equal((await handler(req(url,cookie,body))).status,403,'Client financial writes remain forbidden');
    assert.equal((await app.ledgerGET(req('/api/client-ledger?year=2026&clientId=2',cookie))).status,403);assert.equal((await app.treasuryGET(req('/api/treasury?month=2026-12',cookie))).status,403);
  }
  assert.deepEqual((await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results,beforeMutation);
});
