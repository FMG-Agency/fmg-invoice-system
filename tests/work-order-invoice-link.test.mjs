import assert from 'node:assert/strict';
import {mkdir, readFile, readdir} from 'node:fs/promises';
import test from 'node:test';
import {build} from 'esbuild';

test('existing invoice links enforce ownership and preserve document, financial and numbering data', async t => {
  process.env.TURSO_DATABASE_URL='file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work',{recursive:true});
  globalThis.workOrderInvoiceBlobWrites=0;
  const authFixture=`
    export async function ensureAuthDatabase(){}
    export async function getSession(request){return globalThis.workOrderInvoiceSessions[request.headers.get('x-test-session')] ?? null;}
    export async function requireAuth(request){return await getSession(request) ? null : Response.json({error:'Authentication required'}, {status:401});}
    export async function requirePermission(request,permission){const session=await getSession(request);return !session ? Response.json({error:'Authentication required'},{status:401}) : session.isAdmin || session.permissions.includes(permission) ? null : Response.json({error:'Permission required'},{status:403});}
    export async function requireAnyPermission(request,permissions){const session=await getSession(request);return !session ? Response.json({error:'Authentication required'},{status:401}) : session.isAdmin || permissions.some(permission=>session.permissions.includes(permission)) ? null : Response.json({error:'Permission required'},{status:403});}
  `;
  await build({
    stdin:{contents:`export {GET as productionState, POST as production} from './app/api/production/route'; export {GET as state, POST as save} from './app/api/state/route'; export {database} from './app/lib/database'; export {getClientLedgerState,mutateClientLedger} from './app/lib/client-ledger'; export {listTrash,restoreTrash} from './app/lib/trash';`,resolveDir:process.cwd()},
    outfile:'work/work-order-invoice-link-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',
    plugins:[{name:'isolated-work-order-invoice-services',setup(builder){
      builder.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'link-fixture'}));
      builder.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'link-fixture'}));
      builder.onLoad({filter:/.*/,namespace:'link-fixture'},({path})=>({contents:path==='auth'?authFixture:"export async function put(){globalThis.workOrderInvoiceBlobWrites++;return {url:'fixture-only'};} export async function get(){return null;} export async function del(){}"}));
    }}],
  });
  const app=await import('../work/work-order-invoice-link-test.mjs');
  const db=app.database;
  for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()){
    for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(value=>value.trim())) await db.prepare(sql).run();
  }
  const admin={userId:1,username:'link-admin',displayName:'Link Administrator',roleLabel:'Administrator',isAdmin:true,permissions:[],clientId:null,employeeId:null};
  const owner={...admin,userId:2,username:'link-owner',displayName:'Link Owner',roleLabel:'Account Manager',isAdmin:false,permissions:['production','invoices']};
  const other={...owner,userId:3,username:'other-owner',displayName:'Other Owner'};
  globalThis.workOrderInvoiceSessions={admin,owner,other,noDocuments:{...owner,permissions:['production']},allData:{...owner,permissions:['production','all_data']},allDocumentPermissions:{...owner,permissions:['production','invoices','all_data']},adminLabel:{...owner,roleLabel:'Administrator',permissions:['production','invoices','all_data']},noProduction:{...owner,permissions:['invoices']},viewer:{...owner,roleLabel:'Designer'},preview:{...admin,preview:true},ownerPreview:{...owner,preview:true}};
  for(const session of [admin,owner,other]) await db.prepare("INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,permissions_json) VALUES(?,?,?,?,'fixture','fixture',1,?,?)").bind(session.userId,session.username,session.displayName,session.roleLabel,session.isAdmin?1:0,JSON.stringify(session.permissions)).run();
  const request=(url,body,session='admin')=>new Request('https://fixture.test'+url,{method:body===undefined?'GET':'POST',headers:{'x-test-session':session,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const post=async(fn,body,session='admin')=>{const response=await fn(request('/api/production',body,session));return {status:response.status,data:await response.json()};};
  const ok=async(fn,body,session='admin')=>{const response=await post(fn,body,session);assert.equal(response.status,200,JSON.stringify(response.data));return response.data;};
  const get=async(url,session='admin')=>{const response=await app.productionState(request(url,undefined,session));return {status:response.status,data:await response.json()};};
  const state=async()=>{const response=await app.state(request('/api/state'));assert.equal(response.status,200);return response.json();};
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  await ok(app.save,{action:'createClient',data:{name:'Invoice link client',companyName:'Invoice Link Brand',agencyKey:'fmg'}});
  await ok(app.save,{action:'createClient',data:{name:'Unrelated client',companyName:'Other Brand',agencyKey:'fmg'}});
  const initial=await state();
  const client=initial.clients.find(row=>row.companyName==='Invoice Link Brand');
  const otherClient=initial.clients.find(row=>row.companyName==='Other Brand');
  const media=initial.categories.find(row=>row.name==='Media Guide');
  const fees=initial.categories.find(row=>row.name==='Agency Fees');
  assert.ok(client&&otherClient&&media&&fees);
  globalThis.workOrderInvoiceSessions.client={...admin,clientId:client.id};
  const scope=(clientId=client.id)=>({documentType:'media_guide',clientId,bundles:[{id:'bundle',catalogId:3,name:'Work order package',price:500,inputs:['Camera'],outputs:['Video']}],addons:[],workDate:today,accountNote:'Original work order brief',contentNote:'Content note',contentReferences:[]});
  const invoiceData={type:'invoice',companyKey:'fmg',clientId:client.id,categoryId:fees.id,date:today,preparedBy:'Original document author',currency:'EGP',project:'Pre-existing project',paymentTerms:'Original payment terms',notesExclusions:'Original notes',discount:25,tax:5,items:[{id:'original-item',description:'Existing invoice  text\nSecond line',qty:1,unitPrice:1000}],pdfBase64:Buffer.from('Synthetic PDF only').toString('base64')};
  const createInvoice=async(extra={})=>{
    const previous=new Set((await db.prepare('SELECT id FROM documents').all()).results.map(row=>row.id));
    return (await ok(app.save,{action:'saveDocument',data:{...invoiceData,...extra}})).documents.find(row=>!previous.has(row.id));
  };
  const createOrder=async(session='owner',clientId=client.id)=>{
    const previous=new Set((await db.prepare('SELECT id FROM production_work_orders').all()).results.map(row=>row.id));
    return (await ok(app.production,{action:'create',data:scope(clientId)},session)).orders.find(row=>!previous.has(row.id));
  };
  const resources={callTime:'13:00',options:[{id:'studio',type:'location',name:'Local studio',price:0,billingMode:'included'}],productionNote:'Original resource note'};
  const complete=async(order,session='owner')=>ok(app.production,{action:'complete',id:order.id,data:resources},session);
  const link=(order,invoice)=>({action:'linkInvoice',id:order.id,invoiceId:invoice.id});
  const unlink=(order,invoice)=>({action:'unlinkInvoice',id:order.id,invoiceId:invoice.id});
  const options=order=>'/api/production?invoiceOptionsFor='+order.id;
  const documentRow=id=>db.prepare('SELECT * FROM documents WHERE id=?').bind(id).first();
  const orderRow=id=>db.prepare('SELECT * FROM production_work_orders WHERE id=?').bind(id).first();
  const counters=async()=>({categories:(await db.prepare('SELECT id,counter FROM categories ORDER BY id').all()).results,quotations:(await db.prepare('SELECT * FROM quotation_counters ORDER BY category_id').all()).results,orders:(await db.prepare('SELECT * FROM work_order_counters ORDER BY id').all()).results});
  const notifications=async()=>(await db.prepare('SELECT * FROM system_notifications ORDER BY id').all()).results;
  const payments=async()=>(await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results;
  const ledger=()=>app.getClientLedgerState({year:Number(today.slice(0,4)),month:Number(today.slice(5,7)),currency:'EGP',clientId:client.id});
  const unchangedApartFromLink=(after,before,workOrderId)=>assert.deepEqual(after,{...before,production_work_order_id:workOrderId},'Linking must only set the invoice relationship, preserving even its update timestamp');

  const pendingOrder=await createOrder();
  const eligible=await createInvoice();
  const eligibleMedia=await createInvoice({categoryId:media.id,project:'Available Media Guide'});
  const eligibleUsd=await createInvoice({currency:'USD',project:'Foreign-currency invoice'});
  const quotation=await createInvoice({type:'quotation'});
  const unrelated=await createInvoice({clientId:otherClient.id});
  const otherCompany=await createInvoice({companyKey:'digital_empire'});
  const linkedByDocument=await createInvoice({project:'Document pointer occupied'});
  const documentPointerOrder=await createOrder();
  await db.prepare('UPDATE documents SET production_work_order_id=? WHERE id=?').bind(documentPointerOrder.id,linkedByDocument.id).run();
  const linkedByOrder=await createInvoice({project:'Work order pointer occupied'});
  const orderPointerOrder=await createOrder();
  await db.prepare('UPDATE production_work_orders SET draft_invoice_id=? WHERE id=?').bind(linkedByOrder.id,orderPointerOrder.id).run();
  const deletedInvoice=await createInvoice();
  await ok(app.save,{action:'deleteDocument',id:deletedInvoice.id});

  await t.test('invoice choices filter both relationship directions, client/company and document type without exposing full documents',async()=>{
    for(const session of ['admin','owner','allData']){
      const response=await get(options(pendingOrder),session);
      assert.equal(response.status,200,JSON.stringify(response.data));
      assert.deepEqual(response.data.invoices.map(row=>row.id).sort((a,b)=>a-b),[eligible.id,eligibleMedia.id,eligibleUsd.id].sort((a,b)=>a-b));
      for(const invoice of response.data.invoices){
        for(const key of ['id','generatedCode','date','total','currency','project','categoryName']) assert.ok(key in invoice,key);
        assert.equal(invoice.items,undefined);assert.equal(invoice.items_json,undefined);
      }
    }
    for(const [session,expected] of [['none',401],['noDocuments',403],['noProduction',403],['viewer',403],['client',403]]) assert.equal((await get(options(pendingOrder),session)).status,expected,session);
    assert.ok([403,404].includes((await get(options(pendingOrder),'other')).status),'Another Account Manager cannot list another owner\'s invoice candidates');
    assert.equal((await get('/api/production?invoiceOptionsFor=999999','admin')).status,404);
    for(const value of ['0','-1','invalid']) assert.equal((await get('/api/production?invoiceOptionsFor='+value)).status,400);
    assert.equal((await get('/api/production','owner')).data.canLinkExistingInvoices,true);
    assert.equal((await get('/api/production','noDocuments')).data.canLinkExistingInvoices,false);
  });

  await t.test('only a trusted administrator can convert an order, regardless of ownership, document access or account-view permissions',async()=>{
    for(const [session,canConvert] of [['admin',true],['owner',false],['allData',false],['allDocumentPermissions',false],['adminLabel',false],['viewer',false],['preview',false],['ownerPreview',false],['client',false]]){
      const response=await get('/api/production',session);
      assert.equal(response.status,200,session+': '+JSON.stringify(response.data));
      assert.equal(response.data.canConvertInvoices,canConvert,session);
    }
    const order=await createOrder();await complete(order);
    const snapshot=async()=>({documents:(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,orders:(await db.prepare('SELECT * FROM production_work_orders ORDER BY id').all()).results,counters:await counters(),notices:await notifications(),payments:await payments(),blobWrites:globalThis.workOrderInvoiceBlobWrites});
    const before=await snapshot();
    for(const [session,expected] of [['none',401],['owner',403],['other',403],['noDocuments',403],['allData',403],['allDocumentPermissions',403],['adminLabel',403],['noProduction',403],['viewer',403],['client',403],['preview',403],['ownerPreview',403]]){
      const result=await post(app.production,{action:'convertInvoice',id:order.id,isAdmin:true,roleLabel:'Administrator',session:{isAdmin:true}},session);
      assert.equal(result.status,expected,session+': '+JSON.stringify(result.data));
      assert.deepEqual(await snapshot(),before,session+' must not change documents, orders, counters, notifications or balances');
    }
    assert.equal((await post(app.production,{action:'convertInvoice',id:999999},'owner')).status,403,'Unauthorized callers cannot inspect whether the order exists');
    const crossOrigin=request('/api/production',{action:'convertInvoice',id:order.id});
    crossOrigin.headers.set('origin','https://untrusted.example');
    assert.equal((await app.production(crossOrigin)).status,403);
    assert.deepEqual(await snapshot(),before,'A rejected origin must not cause any conversion writes');

    const converted=(await ok(app.production,{action:'convertInvoice',id:order.id},'admin')).orders.find(row=>row.id===order.id);
    assert.equal(converted.invoiceLinkKind,'converted');assert.ok(converted.draftInvoiceId);
    assert.equal((await documentRow(converted.draftInvoiceId)).production_work_order_id,order.id);
    const after=await snapshot();
    assert.equal(after.documents.length,before.documents.length+1);
    assert.equal(after.counters.categories.find(row=>row.id===media.id).counter,before.counters.categories.find(row=>row.id===media.id).counter+1);
    assert.deepEqual(after.payments,before.payments,'Conversion alone must not post an invoice to the client ledger');
    assert.equal((await post(app.production,{action:'convertInvoice',id:order.id},'owner')).status,403,'An already converted order remains admin-only');
    assert.deepEqual(await snapshot(),after);
    const repeated=(await ok(app.production,{action:'convertInvoice',id:order.id},'admin')).orders.find(row=>row.id===order.id);
    assert.equal(repeated.draftInvoiceId,converted.draftInvoiceId);
    const replay=await snapshot();
    for(const key of ['documents','counters','notices','payments','blobWrites']) assert.deepEqual(replay[key],after[key],'Admin retry must not duplicate '+key);
    assert.equal((await get('/api/production','owner')).data.canLinkExistingInvoices,true,'Account Managers retain existing invoice link and unlink access');
  });

  await t.test('invalid and unauthorized links never alter documents, work orders, counters or notifications',async()=>{
    const before={documents:(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,orders:(await db.prepare('SELECT * FROM production_work_orders ORDER BY id').all()).results,counters:await counters(),notices:await notifications()};
    for(const [session,expected] of [['none',401],['noDocuments',403],['noProduction',403],['viewer',403],['client',403],['preview',403]]) assert.equal((await post(app.production,link(pendingOrder,eligible),session)).status,expected,session);
    assert.ok([403,404].includes((await post(app.production,link(pendingOrder,eligible),'other')).status));
    for(const [invoice,expected] of [[quotation,404],[unrelated,400],[otherCompany,400],[deletedInvoice,404],[{id:999999},404],[linkedByDocument,409],[linkedByOrder,409]]) assert.equal((await post(app.production,link(pendingOrder,invoice),'owner')).status,expected,JSON.stringify(invoice));
    assert.equal((await post(app.production,{action:'linkInvoice',id:999999,invoiceId:eligible.id})).status,404);
    assert.equal((await post(app.production,{action:'linkInvoice',id:pendingOrder.id,invoiceId:0})).status,400);
    assert.deepEqual((await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,before.documents);
    assert.deepEqual((await db.prepare('SELECT * FROM production_work_orders ORDER BY id').all()).results,before.orders);
    assert.deepEqual(await counters(),before.counters);assert.deepEqual(await notifications(),before.notices);
  });

  await t.test('pending work orders link any invoice category without changing payments, totals, serials, PDFs, ledger or notices',async()=>{
    const current=(await state()).documents.find(row=>row.id===eligible.id);
    await ok(app.save,{action:'sendInvoiceToLedger',id:current.id,version:current.ledgerVersion});
    await app.mutateClientLedger({action:'saveTransaction',requestId:crypto.randomUUID(),clientId:client.id,documentId:eligible.id,type:'payment',amountCents:30000,currency:'EGP',date:today,category:'Receipt',description:'Preserved receipt',paymentMethod:'InstaPay',reference:'saved-payment'},admin);
    const before={invoice:await documentRow(eligible.id),counters:await counters(),payments:await payments(),ledger:await ledger(),notices:await notifications(),blobWrites:globalThis.workOrderInvoiceBlobWrites};
    assert.equal(before.invoice.status,'Partially paid');
    const response=await ok(app.production,link(pendingOrder,eligible),'owner');
    const linked=response.orders.find(row=>row.id===pendingOrder.id);
    assert.equal(linked.draftInvoiceId,eligible.id);assert.equal(linked.draftInvoiceCode,eligible.generatedCode);assert.equal(linked.invoiceLinkKind,'existing');assert.equal(linked.status,'pending_production');
    assert.equal((await orderRow(pendingOrder.id)).invoice_link_kind,'existing');
    unchangedApartFromLink(await documentRow(eligible.id),before.invoice,pendingOrder.id);
    assert.deepEqual(await counters(),before.counters);assert.deepEqual(await payments(),before.payments);assert.deepEqual(await ledger(),before.ledger);assert.deepEqual(await notifications(),before.notices);assert.equal(globalThis.workOrderInvoiceBlobWrites,before.blobWrites);
    const saved=await documentRow(eligible.id);
    const repeated=await Promise.all(Array.from({length:3},()=>post(app.production,link(pendingOrder,eligible),'owner')));
    assert.deepEqual(repeated.map(result=>result.status),[200,200,200]);
    assert.deepEqual(await documentRow(eligible.id),saved);assert.deepEqual(await counters(),before.counters);assert.deepEqual(await notifications(),before.notices);
    assert.equal((await post(app.production,link(pendingOrder,eligibleMedia),'owner')).status,409);
  });

  await t.test('manual links survive work-order edits without invoice synchronization and prevent changing the client',async()=>{
    const invoiceBefore=await documentRow(eligible.id),ledgerBefore=await ledger();
    const editedScope={...scope(),...resources,operationNote:'',accountNote:'Edited work order only',bundles:[{...scope().bundles[0],name:'Updated shoot scope',price:9000}]};
    const result=await ok(app.production,{action:'managerEdit',id:pendingOrder.id,data:editedScope},'owner');
    assert.equal(result.orders.find(row=>row.id===pendingOrder.id).accountNote,'Edited work order only');
    assert.deepEqual(await documentRow(eligible.id),invoiceBefore);assert.deepEqual(await ledger(),ledgerBefore);
    const orderBefore=await orderRow(pendingOrder.id);
    assert.equal((await post(app.production,{action:'managerEdit',id:pendingOrder.id,data:{...editedScope,clientId:otherClient.id}},'owner')).status,409);
    assert.deepEqual(await orderRow(pendingOrder.id),orderBefore);assert.deepEqual(await documentRow(eligible.id),invoiceBefore);
    await complete(pendingOrder);
    const counterBefore=await counters();
    const convertedAgain=await ok(app.production,{action:'convertInvoice',id:pendingOrder.id},'admin');
    assert.equal(convertedAgain.orders.find(row=>row.id===pendingOrder.id).invoiceLinkKind,'existing');
    assert.deepEqual(await documentRow(eligible.id),invoiceBefore);assert.deepEqual(await counters(),counterBefore);
  });

  await t.test('invoice editor cannot move a linked invoice to another client or company',async()=>{
    const before={invoice:await documentRow(eligible.id),order:await orderRow(pendingOrder.id),counters:await counters(),payments:await payments(),ledger:await ledger(),notices:await notifications(),blobWrites:globalThis.workOrderInvoiceBlobWrites};
    for(const change of [{clientId:otherClient.id},{companyKey:'digital_empire'}]){
      const result=await post(app.save,{action:'saveDocument',data:{...invoiceData,id:eligible.id,...change}});
      assert.equal(result.status,409,JSON.stringify(result));
      assert.match(result.data.error,/linked.*work order.*same client and company/i);
    }
    assert.deepEqual(await documentRow(eligible.id),before.invoice);assert.deepEqual(await orderRow(pendingOrder.id),before.order);
    assert.deepEqual(await counters(),before.counters);assert.deepEqual(await payments(),before.payments);assert.deepEqual(await ledger(),before.ledger);assert.deepEqual(await notifications(),before.notices);assert.equal(globalThis.workOrderInvoiceBlobWrites,before.blobWrites);
  });

  await t.test('admin and all-data owners can link; competing choices or competing work orders produce only one relationship',async()=>{
    const adminOrder=await createOrder(),adminInvoice=await createInvoice();
    await ok(app.production,link(adminOrder,adminInvoice));
    const allDataOrder=await createOrder(),allDataInvoice=await createInvoice();
    await ok(app.production,link(allDataOrder,allDataInvoice),'allData');
    const oneOrder=await createOrder(),left=await createInvoice(),right=await createInvoice();
    const beforeCounters=await counters();
    const competing=await Promise.all([post(app.production,link(oneOrder,left),'owner'),post(app.production,link(oneOrder,right),'owner')]);
    assert.deepEqual(competing.map(result=>result.status).sort(),[200,409]);
    const winner=await orderRow(oneOrder.id);
    const linked=(await db.prepare('SELECT id FROM documents WHERE production_work_order_id=?').bind(oneOrder.id).all()).results;
    assert.deepEqual(linked.map(row=>row.id),[winner.draft_invoice_id]);assert.deepEqual(await counters(),beforeCounters);
    const firstOrder=await createOrder(),secondOrder=await createOrder(),sharedInvoice=await createInvoice();
    const shared=await Promise.all([post(app.production,link(firstOrder,sharedInvoice),'owner'),post(app.production,link(secondOrder,sharedInvoice),'owner')]);
    assert.deepEqual(shared.map(result=>result.status).sort(),[200,409]);
    const sharedRow=await documentRow(sharedInvoice.id);
    assert.deepEqual((await db.prepare('SELECT id FROM production_work_orders WHERE draft_invoice_id=?').bind(sharedInvoice.id).all()).results.map(row=>row.id),[sharedRow.production_work_order_id]);
  });

  await t.test('link and conversion races cannot leave two invoices attached or consume a serial when an existing invoice wins',async()=>{
    const order=await createOrder(),invoice=await createInvoice();await complete(order);
    const counterBefore=(await db.prepare('SELECT counter FROM categories WHERE id=?').bind(media.id).first()).counter;
    const countBefore=(await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count;
    const results=await Promise.all([post(app.production,link(order,invoice),'owner'),post(app.production,{action:'convertInvoice',id:order.id},'admin')]);
    assert.ok(results.every(result=>[200,409].includes(result.status)),JSON.stringify(results));
    const savedOrder=await orderRow(order.id);
    const attached=(await db.prepare('SELECT id FROM documents WHERE production_work_order_id=?').bind(order.id).all()).results;
    assert.equal(attached.length,1);assert.equal(attached[0].id,savedOrder.draft_invoice_id);
    const manualWon=savedOrder.draft_invoice_id===invoice.id;
    assert.equal(savedOrder.invoice_link_kind,manualWon?'existing':'converted');
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count,countBefore+(manualWon?0:1));
    assert.equal((await db.prepare('SELECT counter FROM categories WHERE id=?').bind(media.id).first()).counter,counterBefore+(manualWon?0:1));
    if(!manualWon) assert.equal((await documentRow(invoice.id)).production_work_order_id,null);
  });

  await t.test('deletion and restoration preserve manual linkage and cannot overwrite a newer relationship',async()=>{
    const order=await createOrder(),invoice=await createInvoice();await ok(app.production,link(order,invoice),'owner');
    const savedInvoice=await documentRow(invoice.id);
    await ok(app.production,{action:'delete',id:order.id});
    unchangedApartFromLink(await documentRow(invoice.id),savedInvoice,null);
    assert.equal((await post(app.production,link(order,invoice))).status,404);
    const deletedOrder=(await app.listTrash()).find(item=>item.kind==='Work Orders'&&item.title===order.code);assert.ok(deletedOrder);
    await app.restoreTrash(deletedOrder.id);
    assert.equal((await orderRow(order.id)).draft_invoice_id,invoice.id);assert.equal((await orderRow(order.id)).invoice_link_kind,'existing');
    assert.deepEqual(await documentRow(invoice.id),savedInvoice);
    await ok(app.save,{action:'deleteDocument',id:invoice.id});
    assert.equal((await orderRow(order.id)).draft_invoice_id,null);
    const deletedDocument=(await app.listTrash()).find(item=>item.kind==='Invoices'&&item.title===invoice.generatedCode);assert.ok(deletedDocument);
    await app.restoreTrash(deletedDocument.id);
    assert.equal((await orderRow(order.id)).draft_invoice_id,invoice.id);assert.equal((await orderRow(order.id)).invoice_link_kind,'existing');
    assert.deepEqual(await documentRow(invoice.id),savedInvoice);
    await ok(app.production,{action:'managerEdit',id:order.id,data:{...scope(),...resources,operationNote:'',accountNote:'After restoration'}},'owner');
    assert.deepEqual(await documentRow(invoice.id),savedInvoice,'A restored manual link must still skip automatic invoice synchronization');

    const replacementOrder=await createOrder();
    await ok(app.production,{action:'delete',id:order.id});
    const secondDeletion=(await app.listTrash()).find(item=>item.kind==='Work Orders'&&item.title===order.code);assert.ok(secondDeletion);
    await ok(app.production,link(replacementOrder,invoice),'owner');
    const beforeFailedRestore={invoice:await documentRow(invoice.id),replacement:await orderRow(replacementOrder.id)};
    await assert.rejects(()=>app.restoreTrash(secondDeletion.id),/Cannot restore|linked|already/i);
    assert.equal(await orderRow(order.id),null);assert.deepEqual(await documentRow(invoice.id),beforeFailedRestore.invoice);assert.deepEqual(await orderRow(replacementOrder.id),beforeFailedRestore.replacement);
  });

  await t.test('restoring an original manual invoice retains its marker after an intervening conversion was deleted',async()=>{
    const order=await createOrder(),invoice=await createInvoice();await ok(app.production,link(order,invoice),'owner');await complete(order);
    const savedInvoice=await documentRow(invoice.id);
    await ok(app.save,{action:'deleteDocument',id:invoice.id});
    const originalTrash=(await app.listTrash()).find(item=>item.kind==='Invoices'&&item.title===invoice.generatedCode);assert.ok(originalTrash);
    const converted=(await ok(app.production,{action:'convertInvoice',id:order.id},'admin')).orders.find(row=>row.id===order.id);
    assert.equal(converted.invoiceLinkKind,'converted');assert.notEqual(converted.draftInvoiceId,invoice.id);
    await assert.rejects(()=>app.restoreTrash(originalTrash.id),/Cannot restore|linked|already/i);
    assert.equal((await orderRow(order.id)).draft_invoice_id,converted.draftInvoiceId);
    await ok(app.save,{action:'deleteDocument',id:converted.draftInvoiceId});
    await app.restoreTrash(originalTrash.id);
    assert.equal((await orderRow(order.id)).invoice_link_kind,'existing');assert.equal((await orderRow(order.id)).draft_invoice_id,invoice.id);
    assert.deepEqual(await documentRow(invoice.id),savedInvoice);
  });

  for(const deleteOrder of ['invoice first','work order first']){
    await t.test(`both deleted records restore in reverse deletion order with their manual link intact after deleting ${deleteOrder}`,async()=>{
      const order=await createOrder(),invoice=await createInvoice();await ok(app.production,link(order,invoice),'owner');
      const savedInvoice=await documentRow(invoice.id);
      const removeInvoice=()=>ok(app.save,{action:'deleteDocument',id:invoice.id});
      const removeOrder=()=>ok(app.production,{action:'delete',id:order.id});
      if(deleteOrder==='invoice first'){await removeInvoice();await removeOrder();}
      else{await removeOrder();await removeInvoice();}
      assert.equal(await documentRow(invoice.id),null);assert.equal(await orderRow(order.id),null);
      const trash=await app.listTrash();
      const invoiceTrash=trash.find(item=>item.kind==='Invoices'&&item.title===invoice.generatedCode);
      const orderTrash=trash.find(item=>item.kind==='Work Orders'&&item.title===order.code);
      assert.ok(invoiceTrash);assert.ok(orderTrash);
      const firstRestore=deleteOrder==='invoice first'?orderTrash:invoiceTrash;
      const lastRestore=deleteOrder==='invoice first'?invoiceTrash:orderTrash;
      await assert.rejects(()=>app.restoreTrash(lastRestore.id),/Cannot restore|linked|already/i);
      assert.equal(await documentRow(invoice.id),null);assert.equal(await orderRow(order.id),null);
      await app.restoreTrash(firstRestore.id);
      if(deleteOrder==='invoice first'){assert.ok(await orderRow(order.id));assert.equal(await documentRow(invoice.id),null);}
      else{assert.ok(await documentRow(invoice.id));assert.equal(await orderRow(order.id),null);}
      await app.restoreTrash(lastRestore.id);
      const restoredOrder=await orderRow(order.id);
      assert.equal(restoredOrder.draft_invoice_id,invoice.id);assert.equal(restoredOrder.invoice_link_kind,'existing');
      assert.deepEqual(await documentRow(invoice.id),savedInvoice);
      await ok(app.production,{action:'managerEdit',id:order.id,data:{...scope(),...resources,operationNote:'',accountNote:'Edit after restoring both records',bundles:[{...scope().bundles[0],price:8750}]}},'owner');
      assert.deepEqual(await documentRow(invoice.id),savedInvoice,'Restoring both records must retain the manual link and prevent work-order edits from changing the existing invoice');
    });
  }

  await t.test('restoration rejects changed counterpart identity, client or company without leaving partial links',async()=>{
    for(const source of ['documents','production_work_orders']){
      for(const changed of ['created_at','client_id','company']){
        const order=await createOrder(),invoice=await createInvoice();await ok(app.production,link(order,invoice),'owner');
        const deletingInvoice=source==='documents';
        await ok(deletingInvoice?app.save:app.production,{action:deletingInvoice?'deleteDocument':'delete',id:deletingInvoice?invoice.id:order.id});
        const archived=(await app.listTrash()).find(item=>item.kind===(deletingInvoice?'Invoices':'Work Orders')&&item.title===(deletingInvoice?invoice.generatedCode:order.code));assert.ok(archived);
        const targetTable=deletingInvoice?'production_work_orders':'documents',targetId=deletingInvoice?order.id:invoice.id;
        const targetBefore=await db.prepare(`SELECT * FROM ${targetTable} WHERE id=?`).bind(targetId).first();
        const table=changed==='company'&&deletingInvoice?'clients':targetTable;
        const column=changed==='company'?(deletingInvoice?'agency_key':'company_key'):changed;
        const changedId=changed==='company'&&deletingInvoice?client.id:targetId;
        const originalValue=changed==='company'&&deletingInvoice?'fmg':targetBefore[column];
        const newValue=changed==='created_at'?'1999-01-01 01:02:03':changed==='client_id'?otherClient.id:'digital_empire';
        await db.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`).bind(newValue,changedId).run();
        const targetAfterChange=await db.prepare(`SELECT * FROM ${targetTable} WHERE id=?`).bind(targetId).first();
        await assert.rejects(()=>app.restoreTrash(archived.id),/Cannot restore|linked|already/i,`${source}: ${changed}`);
        assert.equal(await db.prepare(`SELECT id FROM ${source} WHERE id=?`).bind(deletingInvoice?invoice.id:order.id).first(),null);
        assert.deepEqual(await db.prepare(`SELECT * FROM ${targetTable} WHERE id=?`).bind(targetId).first(),targetAfterChange);
        assert.ok((await app.listTrash()).some(item=>item.id===archived.id));
        await db.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`).bind(originalValue,changedId).run();
        await app.restoreTrash(archived.id);
        assert.equal((await orderRow(order.id)).draft_invoice_id,invoice.id);assert.equal((await orderRow(order.id)).invoice_link_kind,'existing');assert.equal((await documentRow(invoice.id)).production_work_order_id,order.id);
      }
    }
  });

  await t.test('unlink rejects unauthorized users, previews, foreign origins and invalid expected invoices without changing either record',async()=>{
    const order=await createOrder(),invoice=await createInvoice(),unrelatedInvoice=await createInvoice();
    await ok(app.production,link(order,invoice),'owner');
    const before={invoice:await documentRow(invoice.id),order:await orderRow(order.id),counters:await counters(),notices:await notifications(),blobWrites:globalThis.workOrderInvoiceBlobWrites};
    for(const [session,expected] of [['none',401],['noDocuments',403],['noProduction',403],['viewer',403],['client',403],['preview',403]]) assert.equal((await post(app.production,unlink(order,invoice),session)).status,expected,session);
    assert.ok([403,404].includes((await post(app.production,unlink(order,invoice),'other')).status));
    const foreignRequest=request('/api/production',unlink(order,invoice),'owner');foreignRequest.headers.set('origin','https://foreign-origin.test');
    assert.equal((await app.production(foreignRequest)).status,403);
    assert.equal((await post(app.production,unlink(order,unrelatedInvoice),'owner')).status,409);
    assert.equal((await post(app.production,{action:'unlinkInvoice',id:order.id,invoiceId:0},'owner')).status,400);
    assert.equal((await post(app.production,{action:'unlinkInvoice',id:999999,invoiceId:invoice.id},'owner')).status,404);
    assert.deepEqual(await documentRow(invoice.id),before.invoice);assert.deepEqual(await orderRow(order.id),before.order);
    assert.deepEqual(await counters(),before.counters);assert.deepEqual(await notifications(),before.notices);assert.equal(globalThis.workOrderInvoiceBlobWrites,before.blobWrites);
  });

  await t.test('unlinking a paid invoice preserves its finances and PDF, allows relinking and rejects stale unlink requests',async()=>{
    const order=await createOrder(),invoice=await createInvoice(),replacement=await createInvoice();
    const current=(await state()).documents.find(row=>row.id===invoice.id);
    await ok(app.save,{action:'sendInvoiceToLedger',id:invoice.id,version:current.ledgerVersion});
    await app.mutateClientLedger({action:'saveTransaction',requestId:crypto.randomUUID(),clientId:client.id,documentId:invoice.id,type:'payment',amountCents:Math.round(current.total*100),currency:'EGP',date:today,category:'Receipt',description:'Unlink preserves full payment',paymentMethod:'InstaPay',reference:'unlink-payment'},admin);
    await ok(app.production,link(order,invoice),'owner');
    const before={invoice:await documentRow(invoice.id),replacement:await documentRow(replacement.id),counters:await counters(),payments:await payments(),ledger:await ledger(),notices:await notifications(),trash:await app.listTrash(),blobWrites:globalThis.workOrderInvoiceBlobWrites,count:(await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count};
    assert.equal(before.invoice.status,'Paid');
    const result=await ok(app.production,unlink(order,invoice),'owner');
    const detachedOrder=result.orders.find(row=>row.id===order.id);
    assert.equal(detachedOrder.draftInvoiceId,null);assert.equal((await orderRow(order.id)).draft_invoice_id,null);
    unchangedApartFromLink(await documentRow(invoice.id),before.invoice,null);
    const assertPreserved=async()=>{
      unchangedApartFromLink(await documentRow(invoice.id),before.invoice,null);
      assert.deepEqual(await counters(),before.counters);assert.deepEqual(await payments(),before.payments);assert.deepEqual(await ledger(),before.ledger);assert.deepEqual(await notifications(),before.notices);assert.deepEqual(await app.listTrash(),before.trash);assert.equal(globalThis.workOrderInvoiceBlobWrites,before.blobWrites);
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count,before.count);
    };
    await assertPreserved();
    assert.ok((await get(options(order),'owner')).data.invoices.some(row=>row.id===invoice.id),'The detached invoice remains available for linking');
    assert.deepEqual((await Promise.all(Array.from({length:3},()=>post(app.production,unlink(order,invoice),'owner')))).map(row=>row.status),[200,200,200]);
    await assertPreserved();
    await ok(app.production,link(order,replacement),'allData');
    unchangedApartFromLink(await documentRow(replacement.id),before.replacement,order.id);
    assert.equal((await orderRow(order.id)).draft_invoice_id,replacement.id);
    const linkedReplacement=await documentRow(replacement.id),linkedOrder=await orderRow(order.id);
    for(const session of ['admin','owner']) assert.equal((await post(app.production,unlink(order,invoice),session)).status,409,'An old browser request cannot detach a replacement invoice');
    assert.deepEqual(await documentRow(replacement.id),linkedReplacement);assert.deepEqual(await orderRow(order.id),linkedOrder);await assertPreserved();
    await ok(app.production,unlink(order,replacement),'admin');
    await ok(app.production,link(order,replacement),'allData');
    await ok(app.production,unlink(order,replacement),'allData');
    assert.deepEqual(await documentRow(replacement.id),before.replacement);assert.equal((await orderRow(order.id)).draft_invoice_id,null);await assertPreserved();
  });

  await t.test('unlinking a converted invoice stops automatic invoice synchronization and retains its current serial',async()=>{
    const order=await createOrder();await complete(order);
    const converted=(await ok(app.production,{action:'convertInvoice',id:order.id},'admin')).orders.find(row=>row.id===order.id);
    assert.equal(converted.invoiceLinkKind,'converted');
    const invoice={id:converted.draftInvoiceId},saved=await documentRow(invoice.id),beforeCounters=await counters(),beforeNotices=await notifications(),beforeBlobWrites=globalThis.workOrderInvoiceBlobWrites;
    assert.equal(saved.status,'Draft');
    const sameOrigin=request('/api/production',unlink(order,invoice),'owner');sameOrigin.headers.set('origin','https://fixture.test');
    const result=await app.production(sameOrigin);assert.equal(result.status,200,await result.text());
    assert.equal((await orderRow(order.id)).draft_invoice_id,null);unchangedApartFromLink(await documentRow(invoice.id),saved,null);
    assert.deepEqual(await counters(),beforeCounters);assert.deepEqual(await notifications(),beforeNotices);assert.equal(globalThis.workOrderInvoiceBlobWrites,beforeBlobWrites);
    await ok(app.production,{action:'managerEdit',id:order.id,data:{...scope(),...resources,operationNote:'',accountNote:'Updated after converted invoice detached',bundles:[{...scope().bundles[0],price:12345}]}},'owner');
    unchangedApartFromLink(await documentRow(invoice.id),saved,null);
    assert.deepEqual(await counters(),beforeCounters);assert.equal(globalThis.workOrderInvoiceBlobWrites,beforeBlobWrites);
    assert.ok((await get(options(order),'owner')).data.invoices.some(row=>row.id===invoice.id));
  });

  await t.test('concurrent unlink requests clear one pair once and cannot detach a later replacement',async()=>{
    const order=await createOrder(),invoice=await createInvoice(),replacement=await createInvoice();await ok(app.production,link(order,invoice),'owner');
    const saved=await documentRow(invoice.id),beforeCounters=await counters(),beforeNotices=await notifications();
    const responses=await Promise.all(Array.from({length:4},()=>post(app.production,unlink(order,invoice),'owner')));
    assert.deepEqual(responses.map(row=>row.status),[200,200,200,200]);
    unchangedApartFromLink(await documentRow(invoice.id),saved,null);assert.equal((await orderRow(order.id)).draft_invoice_id,null);
    assert.deepEqual((await db.prepare('SELECT id FROM documents WHERE production_work_order_id=?').bind(order.id).all()).results,[]);
    await ok(app.production,link(order,replacement),'owner');
    const newInvoice=await documentRow(replacement.id),newOrder=await orderRow(order.id);
    const stale=await Promise.all(Array.from({length:3},()=>post(app.production,unlink(order,invoice),'owner')));
    assert.deepEqual(stale.map(row=>row.status),[409,409,409]);
    assert.deepEqual(await documentRow(replacement.id),newInvoice);assert.deepEqual(await orderRow(order.id),newOrder);unchangedApartFromLink(await documentRow(invoice.id),saved,null);
    assert.deepEqual(await counters(),beforeCounters);assert.deepEqual(await notifications(),beforeNotices);
  });

  await t.test('an in-flight work-order edit cannot create a replacement invoice after its original invoice is unlinked',async()=>{
    const order=await createOrder();await complete(order);
    const converted=(await ok(app.production,{action:'convertInvoice',id:order.id},'admin')).orders.find(row=>row.id===order.id);
    const invoice={id:converted.draftInvoiceId},beforeCounters=await counters(),beforeCount=(await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count;
    const statementPrototype=Object.getPrototypeOf(db.prepare('SELECT 1')),originalFirst=statementPrototype.first;
    let resume,markReached,intercepted=false;
    const reached=new Promise(resolve=>{markReached=resolve;}),paused=new Promise(resolve=>{resume=resolve;});
    statementPrototype.first=async function(...args){
      const row=await originalFirst.apply(this,args);
      if(!intercepted&&this.sql.trim()==='SELECT id FROM documents WHERE production_work_order_id = ?'&&this.args[0]===order.id){
        intercepted=true;markReached();await paused;
      }
      return row;
    };
    let editing;
    try{
      editing=post(app.production,{action:'managerEdit',id:order.id,data:{...scope(),...resources,operationNote:'',accountNote:'Editing while unlink completes',bundles:[{...scope().bundles[0],price:7654}]}},'owner');
      await Promise.race([reached,editing.then(result=>{throw new Error('Edit finished before the expected invoice read: '+JSON.stringify(result));})]);
      await ok(app.production,unlink(order,invoice),'owner');
      const detachedInvoice=await documentRow(invoice.id);
      resume();const result=await editing;assert.equal(result.status,200,JSON.stringify(result));
      assert.equal((await orderRow(order.id)).draft_invoice_id,null);
      assert.deepEqual((await db.prepare('SELECT id FROM documents WHERE production_work_order_id=?').bind(order.id).all()).results,[]);
      assert.deepEqual(await documentRow(invoice.id),detachedInvoice);
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count,beforeCount);
      assert.deepEqual(await counters(),beforeCounters);
    }finally{resume();statementPrototype.first=originalFirst;if(editing)await editing;}
  });
});
