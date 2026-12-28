import assert from 'node:assert/strict';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('work-order conversions take current invoice numbers; creators survive edits and legacy codes stay unchanged', async () => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  globalThis.documentTestSession = { userId: 101, username: 'fixture', displayName: 'Original Author', roleLabel: 'Administrator', isAdmin: true, permissions: [], clientId: null, employeeId: null };
  await mkdir(new URL('../work/', import.meta.url), { recursive: true });
  const bundle = new URL('../work/document-test.mjs', import.meta.url);
  await build({ stdin: { contents: `export { GET as retiredAccounts, POST as retiredAccountsPost } from './app/api/client-accounts/route'; export { GET as retiredFinance, POST as retiredFinancePost } from './app/api/client-finance/route'; export { POST as directorySave, GET as directoryGet } from './app/api/production-directory/route'; export { database } from './app/lib/database'; export { POST as production } from './app/api/production/route'; export { GET as state, POST as save } from './app/api/state/route'; export { reserveWorkOrderNumber } from './app/lib/document-metadata'; export {POST as tasks, GET as taskState} from './app/api/tasks/route'; export {GET as pdf} from './app/api/pdf/[id]/route'; export {ensureClientLedger,getClientLedgerState,mutateClientLedger} from './app/lib/client-ledger';`, resolveDir: process.cwd() }, outfile: fileURLToPath(bundle), bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins: [{ name: 'isolated-auth-storage', setup(b) {
    b.onResolve({ filter: /auth-server$/ }, () => ({ path: 'auth', namespace: 'fixture' }));
    b.onResolve({ filter: /^@vercel\/blob$/ }, () => ({ path: 'blob', namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({path}) => ({ contents: path === 'auth' ? `export async function ensureAuthDatabase(){} export async function getSession(){return globalThis.documentTestSession;} export async function requireAuth(){return globalThis.documentTestSession ? null : Response.json({}, {status:401});} export async function requireAnyPermission(){return requireAuth();} export async function requirePermission(){return requireAuth();}` : `export async function get(){globalThis.documentBlobReads=(globalThis.documentBlobReads||0)+1;return null;} export async function put(){return {url:'mock-only'};} export async function del(){}` }));
  }}] });
  const app = await import(bundle.href);
  for (const f of (await readdir(new URL('../drizzle/', import.meta.url))).filter(f => f.endsWith('.sql')).sort()) {
    for (const sql of (await readFile(new URL('../drizzle/'+f, import.meta.url),'utf8')).split('--> statement-breakpoint').filter(s=>s.trim())) await app.database.prepare(sql).run();
  }
  for (const id of [101,102]) await app.database.prepare("INSERT INTO auth_users (id,username,role_label,password_hash,password_salt,password_iterations,is_admin) VALUES (?,?,'Administrator','fixture','fixture',1,1)").bind(id,'fixture-'+id).run();
  const request = body => new Request('https://fixture.test/api/state',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  async function call(fn,body) { const r=await fn(request(body)); const result=await r.json(); assert.equal(r.status,200,JSON.stringify(result)); return result; }
  let state=await app.state(new Request('https://fixture.test/api/state')).then(async r=>{const b=await r.json();assert.equal(r.status,200,JSON.stringify(b));return b;});
  assert.equal(state.clients.length,0,'Retired finance import must not create clients or ledger entries');
  for(const endpoint of [app.retiredAccounts,app.retiredAccountsPost,app.retiredFinance,app.retiredFinancePost]) assert.equal((await endpoint(request({}))).status,410);
  state=await call(app.save,{action:'createClient',data:{name:'Fixture client',companyName:'Fixture Brand'}});
  const category=state.categories.find(c=>c.name==='Media Guide');
  const client=state.clients[0];
  // Only active internal administrators receive document creation alerts.
  for (const [id,isAdmin,active,clientId] of [[201,1,0,null],[202,0,1,null],[203,1,1,client.id]]) {
    await app.database.prepare("INSERT INTO auth_users (id,username,role_label,password_hash,password_salt,password_iterations,is_admin,active,client_id) VALUES (?,?,'Fixture','fixture','fixture',1,?,?,?)").bind(id,'notification-fixture-'+id,isAdmin,active,clientId).run();
  }
  const documentNotices=async id=>(await app.database.prepare("SELECT user_id,type,title,message,target_view,entity_id FROM system_notifications WHERE type IN ('document_invoice_created','document_quotation_created') AND entity_id=? ORDER BY user_id,id").bind(id).all()).results;
  async function assertDocumentCreated(document,author) {
    const notices=await documentNotices(document.id);
    assert.deepEqual(notices.map(n=>n.user_id),[101,102],'Each active internal administrator, including an admin creator, receives exactly one notice');
    for (const notice of notices) {
      assert.equal(notice.type,`document_${document.type}_created`);
      assert.equal(notice.target_view,document.type);
      assert.equal(notice.entity_id,document.id);
      const text=notice.title+' '+notice.message;
      for(const expected of [document.generatedCode,author,client.companyName||client.name]) assert.ok(text.includes(expected),`Notification must identify ${expected}: ${text}`);
    }
    return notices;
  }
  const data={type:'quotation',companyKey:'fmg',clientId:client.id,categoryId:category.id,date:'2026-09-10',preparedBy:'Finance Department',currency:'EGP',status:'Draft',items:[{id:'item',description:'Fixture',qty:1,unitPrice:10,textAlign:'right',fontSize:12,formatting:{description:{align:'center',marks:[{start:0,end:3,bold:true,fontSize:18}]}},tableFormat:{fontSize:10}}],pdfBase64:Buffer.from('Isolated PDF placeholder').toString('base64')};
  state=await call(app.save,{action:'saveDocument',data});
  const legacy=state.documents[0];
  assert.match(legacy.generatedCode,/-QMG0001$/);
  assert.equal(state.categories.find(c=>c.id===category.id).counter,category.counter,'Quotation must not consume invoice numbers');
  assert.equal(legacy.createdByName,'Original Author');
  assert.equal(legacy.createdByUserId,101);
  assert.equal(legacy.items[0].textAlign,'right');
  assert.equal(legacy.items[0].fontSize,12);
  assert.equal(legacy.items[0].formatting.description.marks[0].bold,true);
  assert.equal(legacy.items[0].formatting.description.marks[0].fontSize,18);
  assert.equal(legacy.items[0].tableFormat.fontSize,10);
  const quotationNotices=await assertDocumentCreated(legacy,'Original Author');
  await call(app.save,{action:'saveDocument',data:{...data,id:legacy.id}});
  assert.deepEqual(await documentNotices(legacy.id),quotationNotices,'Editing a quotation must not send another creation alert');
  for (const fontSize of [0,25,100]) assert.equal((await app.save(request({action:'saveDocument',data:{...data,items:[{...data.items[0],fontSize}]}}))).status,400);
  for(const type of ['quotation','invoice']) {
    const multi=await call(app.save,{action:'saveDocument',data:{...data,type,items:[{id:'b1',description:'Bundle one',kind:'package',catalogId:3,qty:1,unitPrice:100},{id:'b2',description:'Bundle two',kind:'package',catalogId:4,qty:2,unitPrice:200}]}});
    assert.equal(multi.documents[0].items.filter(item=>item.kind==='package').length,2);
    assert.equal(multi.documents[0].total,500);
    await assertDocumentCreated(multi.documents[0],'Original Author');
  }
  const beforeEmployeeCreate={...globalThis.documentTestSession};
  globalThis.documentTestSession={...beforeEmployeeCreate,userId:202,displayName:'Account Manager Author',roleLabel:'Account Manager',isAdmin:false,permissions:['quotations']};
  const employeeDocument=(await call(app.save,{action:'saveDocument',data})).documents.find(d=>d.createdByUserId===202);
  assert.ok(employeeDocument);
  await assertDocumentCreated(employeeDocument,'Account Manager Author');
  globalThis.documentTestSession=beforeEmployeeCreate;
  // Simulate an old record with no author tracking, preserving its real code.
  await app.database.prepare("UPDATE documents SET created_by_name='', created_by_user_id=NULL WHERE id=?").bind(legacy.id).run();
  const scope={clientId:client.id,bundles:[{id:'bundle',catalogId:3,name:'Fixture package',price:10,inputs:[],outputs:[]}],addons:[],workDate:'2026-09-10',accountNote:'',contentNote:'Creative direction',contentReferences:['https://example.com/reference']};
  const invoiceCounterBeforeOrder=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  const prod=await call(app.production,{action:'create',data:{...scope,documentType:'media_guide'}});
  const order=prod.orders[0];
  assert.equal(order.id,1,'New work orders start their own sequence');
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,invoiceCounterBeforeOrder,'Creating a work order must not reserve an invoice number');
  // Directory writes and uploads run against the in-memory DB and mocked Blob only.
  const adminSession = {...globalThis.documentTestSession};
  const crewData = {category:'model',name:'Stories fixture',phone:'01000000000',profileUrl:'',modelGroup:'stories',modelNationality:'egyptian',hourlyRate:null,dailyRate:null,notes:'',active:true};
  const crewState = await call(app.production,{action:'saveCrew',id:null,data:crewData});
  const person = crewState.crew.find(item=>item.name==='Stories fixture');
  assert.equal(person.modelGroup,'stories');
  let directory = await call(app.directorySave,{action:'saveLocation',id:null,data:{name:'Fixture studio',mapUrl:'https://maps.google.com/?q=studio',notes:'Indoor set',active:true}});
  assert.equal(directory.locations[0].name,'Fixture studio');
  directory = await call(app.directorySave,{action:'saveReview',data:{crewId:person.id,workOrderId:order.id,shootName:'Fixture shoot',shootDate:'2026-09-20',rating:4,comment:'On time'}});
  assert.equal(directory.reviews[0].rating,4);
  assert.equal(directory.reviews[0].authorName,'Original Author');
  assert.equal((await app.directorySave(request({action:'saveReview',data:{crewId:person.id,workOrderId:null,shootName:'Old shoot',shootDate:'2026-09-20',rating:9,comment:''}}))).status,400);
  globalThis.documentTestSession={...adminSession,isAdmin:false,roleLabel:'Content Creator',permissions:['production']};
  assert.equal((await app.directorySave(request({action:'saveLocation',id:null,data:{name:'Forbidden',mapUrl:'https://example.com',notes:'',active:true}}))).status,403);
  globalThis.documentTestSession=adminSession;
  function photoRequest(bytes,type='image/png') {const form=new FormData();form.set('kind','crew');form.set('id',String(person.id));form.set('photo',new File([bytes],'photo.png',{type}));return new Request('https://fixture.test/api/production-directory',{method:'POST',body:form});}
  assert.equal((await app.directorySave(photoRequest('not an image'))).status,400);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=','base64');
  assert.equal((await app.directorySave(photoRequest(png))).status,200);
  assert.ok((await app.database.prepare('SELECT photo_key AS key FROM production_crew_members WHERE id=?').bind(person.id).first()).key.startsWith('production-directory/crew/'));
  globalThis.documentTestSession={...adminSession,isAdmin:false,roleLabel:'Content Creator',permissions:['production']};
  assert.equal((await app.directorySave(request({action:'removePhoto',kind:'crew',id:person.id}))).status,403);
  globalThis.documentTestSession=adminSession;
  await call(app.directorySave,{action:'removePhoto',kind:'crew',id:person.id});
  assert.equal((await app.database.prepare('SELECT photo_key AS key FROM production_crew_members WHERE id=?').bind(person.id).first()).key,'');
  assert.equal((await app.directoryGet(new Request('https://fixture.test/api/production-directory?photo=crew&id='+person.id))).status,404);
  globalThis.documentTestSession={...adminSession,userId:102,isAdmin:false,permissions:['quotations']};
  const ownState=await call(app.save,{action:'saveDocument',data:{...data,items:[{...data.items[0],description:'Own quotation'}]}});
  assert.ok(ownState.documents.length>0);
  assert.ok(ownState.documents.every(d=>d.type==='quotation' && d.createdByUserId===102));
  assert.equal((await app.save(request({action:'saveDocument',data:{...data,id:legacy.id}}))).status,403);
  assert.equal((await app.pdf(new Request('https://fixture.test/api/pdf/'+legacy.id),{params:Promise.resolve({id:String(legacy.id)})})).status,403);
  globalThis.documentTestSession=null;
  assert.equal((await app.directoryGet(new Request('https://fixture.test/api/production-directory?photo=crew&id='+person.id))).status,401);
  globalThis.documentTestSession=adminSession;
  globalThis.documentTestSession={...adminSession,isAdmin:false,roleLabel:'Content Creator',permissions:['production']};
  assert.equal((await app.production(request({action:'deleteCrew',id:person.id}))).status,403);
  globalThis.documentTestSession=adminSession;
  const afterCrewDelete=await call(app.production,{action:'deleteCrew',id:person.id});
  assert.equal(afterCrewDelete.crew.some(item=>item.id===person.id),false);
  assert.equal((await app.production(request({action:'deleteCrew',id:person.id}))).status,404);
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS count FROM production_crew_reviews WHERE crew_id=?').bind(person.id).first()).count,1);
  assert.equal((await app.production(request({action:'saveCrew',id:person.id,data:crewData}))).status,404);
  const options=[{id:'location',type:'location',name:'Fixture studio',price:0,billingMode:'included'}];
  // Several manual invoices can be created while the work order waits for conversion.
  state=await call(app.save,{action:'saveDocument',data:{...data,type:'invoice'}});
  const manual=state.documents[0];
  const manualNotices=await assertDocumentCreated(manual,'Original Author');
  assert.notEqual(Number(manual.generatedCode.match(/(\d+)$/)[1]),order.id);
  const interveningInvoices=[manual];
  for(let i=0;i<2;i++){
    const createdState=await call(app.save,{action:'saveDocument',data:{...data,type:'invoice'}});
    interveningInvoices.push(createdState.documents[0]);
  }
  globalThis.documentTestSession={...globalThis.documentTestSession,userId:102,displayName:'Approving Manager'};
  assert.equal(order.status,'pending_production');
  assert.equal(order.contentNote,'Creative direction');
  assert.deepEqual(order.contentReferences,['https://example.com/reference']);
  assert.equal((await app.production(request({action:'convertInvoice',id:order.id}))).status,409);
  await call(app.production,{action:'complete',id:order.id,data:{callTime:'13:00',options,productionNote:''}});
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS n FROM documents WHERE production_work_order_id=?').bind(order.id).first()).n,0);
  await call(app.production,{action:'managerEdit',id:order.id,data:{...scope,callTime:'13:00',options,productionNote:'',operationNote:''}});
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS n FROM documents WHERE production_work_order_id=?').bind(order.id).first()).n,0);
  const conversionAdmin={...globalThis.documentTestSession};
  const owningManager={...adminSession,isAdmin:false,roleLabel:'Account Manager',permissions:['production','invoices','all_data','finance']};
  globalThis.documentTestSession=owningManager;
  await call(app.production,{action:'managerEdit',id:order.id,data:{...scope,callTime:'13:00',options,productionNote:'',operationNote:''}});
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS n FROM documents WHERE production_work_order_id=?').bind(order.id).first()).n,0,'An owning manager edit must not create an invoice indirectly');
  const conversionBeforeDenied={
    order:await app.database.prepare('SELECT * FROM production_work_orders WHERE id=?').bind(order.id).first(),
    counter:(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,
    documents:(await app.database.prepare('SELECT * FROM documents ORDER BY id').all()).results,
    notices:(await app.database.prepare("SELECT * FROM system_notifications WHERE type='document_invoice_created' ORDER BY id").all()).results,
  };
  for(const session of [owningManager,{...owningManager,roleLabel:'Administrator'},{...conversionAdmin,preview:true},{...conversionAdmin,clientId:client.id}]){
    globalThis.documentTestSession=session;
    assert.equal((await app.production(request({action:'convertInvoice',id:order.id}))).status,403,'Only a real internal administrator can convert, even when invoice access or the Administrator title is present');
    assert.deepEqual(await app.database.prepare('SELECT * FROM production_work_orders WHERE id=?').bind(order.id).first(),conversionBeforeDenied.order);
    assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,conversionBeforeDenied.counter);
    assert.deepEqual((await app.database.prepare('SELECT * FROM documents ORDER BY id').all()).results,conversionBeforeDenied.documents);
    assert.deepEqual((await app.database.prepare("SELECT * FROM system_notifications WHERE type='document_invoice_created' ORDER BY id").all()).results,conversionBeforeDenied.notices,'Denied conversion cannot create a document alert');
  }
  globalThis.documentTestSession=conversionAdmin;
  globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:false,roleLabel:'Production Manager'};
  assert.equal((await app.production(request({action:'convertInvoice',id:order.id}))).status,403);
  globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:true,roleLabel:'Administrator'};
  const beforeWorkOrderConversion=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  await Promise.all(Array.from({length:3},()=>call(app.production,{action:'convertInvoice',id:order.id})));
  await call(app.production,{action:'convertInvoice',id:order.id});
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,beforeWorkOrderConversion+1,'Concurrent first conversions and repeats must allocate exactly one invoice serial');
  state=await app.state(new Request('https://fixture.test/api/state')).then(r=>r.json());
  const linked=state.documents.find(d=>d.productionWorkOrderId===order.id);
  const clientPart = (client.companyName || client.name).trim().replace(/[^A-Za-z0-9\u0600-\u06FF]+/g, '-').replace(/^-|-$/g, '') || 'CLIENT';
  assert.equal(linked.generatedCode, `${clientPart}-MG${String(beforeWorkOrderConversion+1).padStart(4,'0')}`);
  assert.ok(interveningInvoices.every(doc=>Number(doc.generatedCode.match(/(\d+)$/)[1])<Number(linked.generatedCode.match(/(\d+)$/)[1])),'The converted invoice follows every invoice created while its work order was waiting');
  assert.equal((await app.database.prepare('SELECT id FROM production_work_orders WHERE id=?').bind(order.id).first()).id,order.id,'Conversion must not renumber the work order');
  assert.equal(linked.createdByName,'Approving Manager');
  assert.equal(linked.createdByUserId,102);
  const linkedNotices=await assertDocumentCreated(linked,'Approving Manager');
  assert.equal(state.documents.find(d=>d.id===legacy.id).generatedCode,legacy.generatedCode);
  assert.equal(state.documents.find(d=>d.id===legacy.id).createdByName,'');
  // Editing as another account must not overwrite the creator or permanent code.
  state=await call(app.save,{action:'saveDocument',data:{...data,id:manual.id,type:'invoice'}});
  const edited=state.documents.find(d=>d.id===manual.id);
  assert.equal(edited.createdByName,'Original Author');
  assert.equal(edited.generatedCode,manual.generatedCode);
  assert.deepEqual(await documentNotices(manual.id),manualNotices,'Editing an invoice must not send another creation alert');
  await app.database.prepare("UPDATE documents SET generated_code='Legacy-MG0099' WHERE id=?").bind(linked.id).run();
  await call(app.production,{action:'managerEdit',id:order.id,data:{...scope,callTime:'13:00',options,productionNote:'',operationNote:''}});
  assert.equal((await app.database.prepare('SELECT generated_code AS code FROM documents WHERE id=?').bind(linked.id).first()).code,'Legacy-MG0099');
  const count=await app.database.prepare('SELECT COUNT(*) AS total FROM documents WHERE production_work_order_id=?').bind(order.id).first();
  assert.equal(count.total,1);
  assert.deepEqual(await documentNotices(linked.id),linkedNotices,'Editing a work order and syncing its invoice must not send another creation alert');
  // Different work orders and an ordinary invoice can be converted/created at once
  // without reserving old numbers, duplicating codes, or consuming extra serials.
  const beforeParallelOrders=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  const knownOrderIds=new Set((await app.database.prepare('SELECT id FROM production_work_orders').all()).results.map(row=>row.id));
  const parallelOrderIds=[];
  for(let i=0;i<2;i++){
    const created=await call(app.production,{action:'create',data:{...scope,documentType:'media_guide'}});
    const next=created.orders.find(item=>!knownOrderIds.has(item.id));
    assert.ok(next);knownOrderIds.add(next.id);parallelOrderIds.push(next.id);
    await call(app.production,{action:'complete',id:next.id,data:{callTime:'13:00',options,productionNote:''}});
  }
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,beforeParallelOrders);
  const knownDocumentIds=new Set((await app.database.prepare('SELECT id FROM documents').all()).results.map(row=>row.id));
  await Promise.all([
    ...parallelOrderIds.map(id=>call(app.production,{action:'convertInvoice',id})),
    call(app.save,{action:'saveDocument',data:{...data,type:'invoice'}}),
  ]);
  const parallelDocuments=(await app.database.prepare('SELECT id,generated_code AS code,production_work_order_id AS orderId FROM documents').all()).results.filter(row=>!knownDocumentIds.has(row.id));
  assert.equal(parallelDocuments.length,3);
  assert.deepEqual(parallelDocuments.map(row=>Number(row.code.match(/(\d+)$/)[1])).sort((a,b)=>a-b),[1,2,3].map(offset=>beforeParallelOrders+offset));
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,beforeParallelOrders+3);
  assert.ok(parallelOrderIds.every(id=>parallelDocuments.filter(row=>row.orderId===id).length===1));
  // Conversion always follows the current invoice high-water mark, even when a
  // deleted older invoice number is available for ordinary invoice creation.
  const olderInvoice=interveningInvoices[1];
  const olderSerial=Number(olderInvoice.generatedCode.match(/(\d+)$/)[1]);
  await call(app.save,{action:'deleteDocument',id:olderInvoice.id});
  assert.ok(await app.database.prepare('SELECT serial FROM reusable_document_serials WHERE category_id=? AND serial=?').bind(category.id,olderSerial).first());
  const orderAfterDeletion=(await call(app.production,{action:'create',data:{...scope,documentType:'media_guide'}})).orders.find(item=>!knownOrderIds.has(item.id));
  assert.ok(orderAfterDeletion);
  await call(app.production,{action:'complete',id:orderAfterDeletion.id,data:{callTime:'13:00',options,productionNote:''}});
  const currentCounter=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  assert.ok(olderSerial<currentCounter);
  await Promise.all(Array.from({length:3},()=>call(app.production,{action:'convertInvoice',id:orderAfterDeletion.id})));
  const latestConverted=await app.database.prepare('SELECT generated_code AS code FROM documents WHERE production_work_order_id=?').bind(orderAfterDeletion.id).first();
  assert.equal(Number(latestConverted.code.match(/(\d+)$/)[1]),currentCounter+1,'Conversion must not reuse an older deleted invoice number');
  assert.ok(await app.database.prepare('SELECT serial FROM reusable_document_serials WHERE category_id=? AND serial=?').bind(category.id,olderSerial).first(),'Conversion leaves the older reuse slot for ordinary invoice creation');
  await call(app.production,{action:'convertInvoice',id:orderAfterDeletion.id});
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,currentCounter+1,'Repeated conversion does not consume another number');
  const ordinaryReuse=(await call(app.save,{action:'saveDocument',data:{...data,type:'invoice'}})).documents.find(item=>item.generatedCode===olderInvoice.generatedCode);
  assert.ok(ordinaryReuse&&ordinaryReuse.id!==olderInvoice.id,'Ordinary invoice creation retains its existing deletion/reuse policy');
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,currentCounter+1);
  // Recover the known sender of legacy shared deliveries without closing teammates' work.
  for (const [name,value] of [['assigned_users_json','[]'],['submitted_by_name',''],['submission_method','link'],['submission_notes','']]) {
    await app.database.prepare("ALTER TABLE agency_tasks ADD COLUMN " + name + " TEXT NOT NULL DEFAULT '" + value + "'").run();
  }
  const legacyTeam=JSON.stringify([{id:101,displayName:'Old Designer',roleLabel:'Designer'},{id:102,displayName:'Old Editor',roleLabel:'Editor'}]);
  await app.database.prepare("INSERT INTO agency_tasks (title,start_at,deadline_at,assigned_user_id,assigned_user_name,created_by_user_id,created_by_name,status,submitted_at,assigned_users_json,submitted_by_name,submission_method) VALUES ('Legacy shared','2026-09-13T09:00','2026-09-14T18:00',101,'Old Designer',101,'Manager','submitted','2026-09-14T17:00',?,'Old Designer','flash_drive')").bind(legacyTeam).run();
  const recovered=(await app.taskState(request({})).then(r=>r.json())).tasks.find(t=>t.title==='Legacy shared');
  assert.equal(recovered.status,'assigned');
  assert.equal(recovered.submissions.length,1);
  assert.equal(recovered.submissions[0].userId,101);
  assert.equal(recovered.submissions[0].submittedAt,'2026-09-14T17:00');
  await call(app.tasks,{action:'delete',id:recovered.id});
  // Shared task visibility, optional grids and delivery authorization use isolated storage.
  globalThis.documentTestSession={...globalThis.documentTestSession,userId:101,displayName:'Task Creator'};
  const taskResult=await call(app.tasks,{action:'create',data:{title:'Shared grid',notes:'First line\nSecond line',details:'Create three posts',assignedUserId:101,additionalUserIds:[102,102],gridCells:['design','carousel','video'],gridPostNotes:['Design note\nسطر ثاني','','Video note'],startAt:'2026-09-13T09:00',deadlineAt:'2026-09-14T18:00'}});
  const shared=taskResult.tasks[0];
  assert.equal(shared.notes,'First line\nSecond line');
  assert.equal(shared.assignedUsers.length,2);
  assert.deepEqual(shared.gridCells,['design','carousel','video']);
  assert.deepEqual(shared.gridPostNotes,['Design note\nسطر ثاني','','Video note']);
  globalThis.documentTestSession={...globalThis.documentTestSession,userId:103,isAdmin:false,roleLabel:'Designer'};
  assert.equal((await app.taskState(request({})).then(r=>r.json())).tasks.length,0);
  assert.equal((await app.tasks(request({action:'submit',id:shared.id,submissionMethod:'flash_drive'}))).status,403);
  globalThis.documentTestSession={...globalThis.documentTestSession,userId:102,displayName:'Second Employee'};
  assert.equal((await app.taskState(request({})).then(r=>r.json())).tasks.length,1);
  const submitted=await call(app.tasks,{action:'submit',id:shared.id,submissionMethod:'flash_drive',submissionUrl:'unfinished link',submissionNotes:'USB handed to manager'});
  assert.equal(submitted.tasks[0].submissions[0].method,'flash_drive');
  assert.equal(submitted.tasks[0].submissions[0].userName,'Second Employee');
  assert.equal(submitted.tasks[0].status,'assigned');
  assert.equal(submitted.tasks[0].submissions.length,1);
  assert.equal((await app.tasks(request({action:'submit',id:shared.id,submissionMethod:'flash_drive'}))).status,409);
  globalThis.documentTestSession={...globalThis.documentTestSession,userId:101,isAdmin:true,roleLabel:'Administrator'};
  const finished=await call(app.tasks,{action:'submit',id:shared.id,submissionMethod:'link',submissionUrl:'https://example.com/video',submissionPart:'Video'});
  assert.equal(finished.tasks[0].status,'review');
  assert.equal(finished.tasks[0].submissions.length,2);
  assert.equal(finished.tasks[0].submissions.find(s=>s.userId===102).notes,'USB handed to manager');
  assert.ok(finished.tasks[0].submissions.every(s=>s.submittedAt && s.lateMinutes>0));
  const noGrid=await call(app.tasks,{action:'create',data:{title:'No grid',details:'Ordinary work',assignedUserId:101,startAt:'2026-09-13T09:00',deadlineAt:'2026-09-14T18:00'}});
  assert.deepEqual(noGrid.tasks.find(t=>t.title==='No grid').gridCells,[]);
  const deleteId=noGrid.tasks.find(t=>t.title==='No grid').id;
  const offline=await call(app.tasks,{action:'submit',id:deleteId,submissionMethod:'other',submissionUrl:'not a url',submissionNotes:'Handed over in person'});
  assert.equal(offline.tasks.find(t=>t.id===deleteId).submissionUrl,'');
  assert.equal(offline.tasks.find(t=>t.id===deleteId).submissionMethod,'other');
  for (const roleLabel of ['Account Manager','Operation Manager','Administrator']) {
    globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:false,roleLabel};
    assert.equal((await app.tasks(request({action:'delete',id:deleteId}))).status,403);
  }
  assert.ok(await app.database.prepare('SELECT id FROM agency_tasks WHERE id=?').bind(deleteId).first());
  globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:true};
  const afterDelete=await call(app.tasks,{action:'delete',id:deleteId});
  assert.ok(!afterDelete.tasks.some(t=>t.id===deleteId));
  assert.ok(afterDelete.tasks.some(t=>t.id===shared.id));
  assert.equal((await app.tasks(request({action:'delete',id:deleteId}))).status,404);
  // Missing PDFs render from saved data without requiring a save or changing status.
  globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:true,clientId:null};
  // A stored Media Guide PDF must not keep the obsolete row separators.
  await app.database.prepare("UPDATE documents SET pdf_key='fixture/' || generated_code || '.pdf' WHERE id=?").bind(linked.id).run();
  globalThis.documentBlobReads=0;
  const refreshed=await app.pdf(request({}),{params:Promise.resolve({id:String(linked.id)})});
  assert.equal(refreshed.status,200);
  assert.equal(globalThis.documentBlobReads,0,'Media Guide should render saved data, not fetch stale Blob');
  for (const docId of [linked.id,manual.id]) {
    const response=await app.pdf(request({}),{params:Promise.resolve({id:String(docId)})});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'application/pdf');
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
    assert.ok(bytes.length>10000);
  }
  globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:false,clientId:999999};
  assert.equal((await app.pdf(request({}),{params:Promise.resolve({id:String(linked.id)})})).status,403);
  globalThis.documentTestSession={...globalThis.documentTestSession,isAdmin:true,clientId:null};
  const beforeCounter=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  const deletedState=await call(app.save,{action:'deleteDocument',id:manual.id});
  assert.ok(!deletedState.documents.some(d=>d.id===manual.id));
  assert.equal(deletedState.deletedDocuments.find(d=>d.id===manual.id).generatedCode,manual.generatedCode);
  assert.equal(deletedState.deletedDocuments.find(d=>d.id===manual.id).status,'Deleted');
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,beforeCounter);
  const reusedState=await call(app.save,{action:'saveDocument',data:{...data,type:'invoice'}});
  const reusedDoc=reusedState.documents.find(d=>d.generatedCode===manual.generatedCode);
  assert.ok(reusedDoc && reusedDoc.id!==manual.id);
  assert.notEqual(reusedDoc.pdfKey,manual.pdfKey, "Reused serials must not overwrite a recoverable PDF");
  await call(app.save,{action:'deleteDocument',id:reusedDoc.id});
  globalThis.documentTestSession=null;
  assert.equal((await app.pdf(request({}),{params:Promise.resolve({id:String(linked.id)})})).status,401);
  const invoiceCounterBeforeReservations=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  const reserved=await Promise.all(Array.from({length:6},()=>app.reserveWorkOrderNumber()));
  assert.equal(new Set(reserved).size,6);
  assert.ok(reserved.every(n=>n>order.id));
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,invoiceCounterBeforeReservations);
  assert.ok(await app.database.prepare('SELECT serial FROM reusable_document_serials WHERE category_id=? AND serial=?').bind(category.id,Number(manual.generatedCode.match(/(\d+)$/)[1])).first(),'Work-order reservations must leave deleted invoice numbers available for invoices');
  globalThis.documentTestSession=adminSession;
  await call(app.save,{action:'deleteDocument',id:linked.id});
  assert.ok(await app.database.prepare('SELECT serial FROM reusable_document_serials WHERE category_id=? AND serial=99').bind(category.id).first());
  await call(app.production,{action:'delete',id:order.id});
  assert.equal(await app.reserveWorkOrderNumber(),order.id);
  globalThis.documentTestSession=adminSession;
  const paymentState=await call(app.save,{action:'saveDocument',data:{...data,type:'invoice',items:[{id:'payment',description:'Payment fixture',qty:1,unitPrice:1000}]}});
  const invoice=paymentState.documents.find(d=>d.total===1000);
  const partial={action:'setDocumentStatus',id:invoice.id,status:'Partially paid',paidAmount:300};
  assert.equal((await app.save(request(partial))).status,400,'Invoice statuses are no longer a payment input');
  await call(app.save,{action:'sendInvoiceToLedger',id:invoice.id,version:invoice.ledgerVersion});
  const receipt={action:'saveTransaction',requestId:crypto.randomUUID(),clientId:client.id,documentId:invoice.id,type:'payment',amountCents:30000,currency:'EGP',date:'2026-10-01',category:'Receipt',description:'Payment fixture',paymentMethod:'Cash',reference:''};
  for(let i=0;i<2;i++) await app.mutateClientLedger(receipt,adminSession);
  let paid=await app.state(new Request('https://fixture.test/api/state')).then(r=>r.json());
  assert.equal(paid.documents.find(d=>d.id===invoice.id).paid,300);assert.equal(paid.documents.find(d=>d.id===invoice.id).remaining,700);
  assert.equal((await app.database.prepare('SELECT count(*) AS n FROM client_financial_transactions WHERE document_id=?').bind(invoice.id).first()).n,1);
  await app.mutateClientLedger({...receipt,requestId:crypto.randomUUID(),amountCents:70000},adminSession);
  paid=await app.state(new Request('https://fixture.test/api/state')).then(r=>r.json());
  assert.equal(paid.documents.find(d=>d.id===invoice.id).paid,1000);assert.equal(paid.documents.find(d=>d.id===invoice.id).remaining,0);
  assert.equal((await app.database.prepare("SELECT SUM(amount) AS n FROM client_financial_transactions WHERE document_id=? AND type='payment'").bind(invoice.id).first()).n,1000);
  globalThis.documentTestSession={...adminSession,isAdmin:false,permissions:['tasks']};assert.equal((await app.save(request(partial))).status,403);
  globalThis.documentTestSession=null;
  assert.equal((await app.save(request(partial))).status,401);
  assert.equal((await app.save(request({action:'saveDocument',data}))).status,401);

  globalThis.documentTestSession=adminSession;
  // Stale editors cannot post invoices or create receipts by saving a Paid status.
  await app.ensureClientLedger();
  const editorData={...data,type:'invoice',status:'Sent',items:[{id:'paid-editor',description:'Editor settlement fixture',qty:1,unitPrice:733}]};
  const editorState=await call(app.save,{action:'saveDocument',data:editorData});
  const editorInvoice=editorState.documents.find(d=>d.total===733);
  await app.database.prepare("INSERT INTO client_ledger_invoice_exclusions SELECT id,created_at,'Workbook baseline' FROM documents WHERE id=?").bind(editorInvoice.id).run();
  const financeBalance=async()=>(await app.getClientLedgerState({year:Number(new Date().toISOString().slice(0,4)),month:null,currency:'EGP',clientId:client.id})).accounts.find(a=>a.clientId===client.id).balanceCents;
  const editorBefore=await financeBalance();
  for(let i=0;i<3;i++)await call(app.save,{action:'saveDocument',data:{...editorData,id:editorInvoice.id,status:'Paid'}});
  const editorPayments=await app.database.prepare("SELECT id,amount FROM client_financial_transactions WHERE document_id=? AND type='payment'").bind(editorInvoice.id).all();
  assert.equal(editorPayments.results.length,0);
  assert.equal(await financeBalance(),editorBefore,'Saving does not alter imported opening balances or create payments');
  // Already-Paid imported history must not generate a second receipt when its text is edited.
  const historicalData={...editorData,items:[{...editorData.items[0],unitPrice:734}]};
  const historicalState=await call(app.save,{action:'saveDocument',data:historicalData});
  const historicalInvoice=historicalState.documents.find(d=>d.total===734);
  await app.database.prepare("UPDATE documents SET status='Paid' WHERE id=?").bind(historicalInvoice.id).run();
  await app.database.prepare("INSERT INTO client_ledger_invoice_exclusions SELECT id,created_at,'Workbook baseline' FROM documents WHERE id=?").bind(historicalInvoice.id).run();
  const historicalBefore=await financeBalance();
  await call(app.save,{action:'saveDocument',data:{...historicalData,id:historicalInvoice.id,status:'Paid',project:'Text-only correction'}});
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS n FROM client_financial_transactions WHERE document_id=?').bind(historicalInvoice.id).first()).n,0);
  assert.equal(await financeBalance(),historicalBefore);
  // New invoices remain drafts even if a stale editor submits Paid.
  const newPaidData={...editorData,status:'Paid',items:[{...editorData.items[0],unitPrice:735}]};
  const newPaidState=await call(app.save,{action:'saveDocument',data:newPaidData});
  const newPaidInvoice=newPaidState.documents.find(d=>d.total===735);
  assert.equal(newPaidInvoice.paid,0);
  assert.equal(newPaidInvoice.remaining,735);
  assert.equal(newPaidInvoice.status,'Draft');
  await call(app.save,{action:'saveDocument',data:{...newPaidData,id:newPaidInvoice.id}});
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS n FROM client_financial_transactions WHERE document_id=?').bind(newPaidInvoice.id).first()).n,0);
  // Existing explicit receipts remain intact; invoice edits never add payments.
  const splitData={...editorData,items:[{...editorData.items[0],unitPrice:736}]};
  const splitState=await call(app.save,{action:'saveDocument',data:splitData});
  const splitInvoice=splitState.documents.find(d=>d.total===736);
  const explicit=await app.database.prepare("INSERT INTO client_financial_transactions(client_id,document_id,type,amount,currency,transaction_date,source_key) VALUES(?,?,'payment',100,'EGP','2026-12-21','editor-explicit-fixture')").bind(client.id,splitInvoice.id).run();
  await app.database.prepare("UPDATE documents SET status='Partially paid' WHERE id=?").bind(splitInvoice.id).run();
  await call(app.save,{action:'saveDocument',data:{...splitData,id:splitInvoice.id,status:'Paid'}});
  assert.equal((await app.database.prepare('SELECT amount FROM client_financial_transactions WHERE id=?').bind(explicit.meta.last_row_id).first()).amount,100);
  assert.equal(await app.database.prepare('SELECT amount FROM client_financial_transactions WHERE source_key=?').bind(`invoice-payment:${splitInvoice.id}`).first(),null);
  assert.equal((await app.save(request({action:'saveDocument',data:{...splitData,id:splitInvoice.id,status:'Paid',currency:'USD'}}))).status,400);
  assert.equal((await app.save(request({action:'saveDocument',data:{...splitData,id:splitInvoice.id,status:'Paid',items:[{...splitData.items[0],unitPrice:50}]}}))).status,400);

  // This quotation was saved before many invoices. Even an older deleted invoice
  // slot must not pull its eventual converted invoice back to an old number.
  const oldQuotationConversionSlot=interveningInvoices[2];
  const oldQuotationConversionSerial=Number(oldQuotationConversionSlot.generatedCode.match(/(\d+)$/)[1]);
  await call(app.save,{action:'deleteDocument',id:oldQuotationConversionSlot.id});
  assert.ok(await app.database.prepare('SELECT serial FROM reusable_document_serials WHERE category_id=? AND serial=?').bind(category.id,oldQuotationConversionSerial).first());
  const quotationCounterBefore=(await app.database.prepare('SELECT counter FROM quotation_counters WHERE category_id=?').bind(category.id).first()).counter;
  const beforeConversion=(await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter;
  assert.ok(oldQuotationConversionSerial<beforeConversion);
  const quotationBefore=await app.database.prepare('SELECT * FROM documents WHERE id=?').bind(legacy.id).first();
  const conversionStates=await Promise.all(Array.from({length:3},()=>call(app.save,{action:'convertQuotation',id:legacy.id})));
  const converted=conversionStates.at(-1).documents.find(d=>d.sourceQuotationId===legacy.id);
  assert.ok(converted);assert.equal(converted.type,'invoice');assert.equal(converted.status,'Draft');assert.match(converted.generatedCode,/-MG\d{4}$/);
  assert.equal(converted.generatedCode,`${clientPart}-MG${String(beforeConversion+1).padStart(4,'0')}`,'Quotation conversion uses the current invoice counter, not the quotation serial or a freed older invoice number');
  assert.equal(converted.total,legacy.total);assert.deepEqual(converted.items,legacy.items);
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS n FROM documents WHERE source_quotation_id=?').bind(legacy.id).first()).n,1);
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,beforeConversion+1);
  assert.equal((await app.database.prepare('SELECT counter FROM quotation_counters WHERE category_id=?').bind(category.id).first()).counter,quotationCounterBefore,'Invoice conversion must not consume a quotation number');
  assert.ok(await app.database.prepare('SELECT serial FROM reusable_document_serials WHERE category_id=? AND serial=?').bind(category.id,oldQuotationConversionSerial).first(),'Quotation conversion does not consume a deleted invoice slot');
  assert.deepEqual(await app.database.prepare('SELECT * FROM documents WHERE id=?').bind(legacy.id).first(),quotationBefore);
  assert.equal(conversionStates.at(-1).documents.find(d=>d.id===legacy.id).convertedInvoiceId,converted.id);
  const convertedNotices=await assertDocumentCreated(converted,'Original Author');
  await call(app.save,{action:'convertQuotation',id:legacy.id});
  assert.equal((await app.database.prepare('SELECT counter FROM categories WHERE id=?').bind(category.id).first()).counter,beforeConversion+1);
  assert.deepEqual(await documentNotices(converted.id),convertedNotices,'Repeated or concurrent quotation conversion must not duplicate notices');
  assert.equal((await app.save(request({action:'convertQuotation',id:converted.id}))).status,404);
  const pdfConverted=await app.pdf(request({}),{params:Promise.resolve({id:String(converted.id)})});assert.equal(pdfConverted.status,200);
  globalThis.documentTestSession={...adminSession,isAdmin:false,permissions:['quotations']};
  assert.equal((await app.save(request({action:'convertQuotation',id:legacy.id}))).status,403);
  globalThis.documentTestSession=adminSession;
  const invoiceAfterQuoteConversion=(await call(app.save,{action:'saveDocument',data:{...data,type:'invoice'}})).documents.find(item=>item.generatedCode===oldQuotationConversionSlot.generatedCode);
  assert.ok(invoiceAfterQuoteConversion&&invoiceAfterQuoteConversion.id!==oldQuotationConversionSlot.id,'Ordinary invoices keep the established deleted-number reuse policy');
  const af=state.categories.find(c=>c.name==='Agency Fees');
  const afState=await call(app.save,{action:'saveDocument',data:{...data,categoryId:af.id}});
  const afQuote=afState.documents.find(d=>d.type==='quotation'&&d.categoryId===af.id);assert.match(afQuote.generatedCode,/-QAF0001$/);
  await call(app.save,{action:'deleteDocument',id:afQuote.id});
  const reuseQuote=await call(app.save,{action:'saveDocument',data:{...data,categoryId:af.id}});
  assert.ok(reuseQuote.documents.some(d=>d.generatedCode===afQuote.generatedCode&&d.id!==afQuote.id));
});
