import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,readdir} from 'node:fs/promises';
import {build} from 'esbuild';

test('Send To explicitly posts one invoice debit, preserves receipts and blocks stale or unauthorized sends',async()=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:"export {GET,POST} from './app/api/state/route'; export {database} from './app/lib/database'; export {getClientLedgerState,mutateClientLedger} from './app/lib/client-ledger'; export {reconcileInvoicePaymentStatement} from './app/lib/invoice-payments'; export {archiveStatement,restoreTrash} from './app/lib/trash';",resolveDir:process.cwd()},outfile:'work/invoice-ledger-send-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-services',setup(b){
    b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));
    b.onResolve({filter:/document-notices$/},()=>({path:'notice',namespace:'fixture'}));
    b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='auth'?"export async function getSession(){return globalThis.sendInvoiceSession} export async function requireAuth(){return globalThis.sendInvoiceSession?null:Response.json({}, {status:401})}":path==='notice'?"export async function notifyDocumentCreated(){}":"export async function put(){if(globalThis.invoiceBlobHook)await globalThis.invoiceBlobHook();return {url:'fixture'}} export async function del(){}"}));
  }}]});
  const app=await import('../work/invoice-ledger-send-test.mjs'),db=app.database;
  for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(s=>s.trim()))await db.prepare(sql).run();
  const admin={userId:1,username:'admin',displayName:'Administrator',isAdmin:true,permissions:[],roleLabel:'Administrator',clientId:null};
  globalThis.sendInvoiceSession=admin;
  await db.prepare("INSERT INTO auth_users(id,username,role_label,password_hash,password_salt,password_iterations,is_admin) VALUES(1,'admin','Administrator','fixture','fixture',1,1)").run();
  const request=(body,headers={})=>new Request('https://fixture.test/api/state',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const post=async(body,headers={})=>{const response=await app.POST(request(body,headers));return {status:response.status,data:await response.json()};};
  const ok=async(body)=>{const result=await post(body);assert.equal(result.status,200,JSON.stringify(result.data));return result.data;};
  const state=async()=>{const response=await app.GET(new Request('https://fixture.test/api/state'));assert.equal(response.status,200);return response.json();};
  const first=await ok({action:'createClient',data:{name:'Send fixture',companyName:'First brand'}});
  const client=first.clients[0],category=first.categories[0];
  const second=await ok({action:'createClient',data:{name:'Other client',companyName:'Second brand'}});
  const other=second.clients.find(c=>c.id!==client.id);
  const base={type:'invoice',companyKey:'fmg',clientId:client.id,categoryId:category.id,date:'2026-12-23',preparedBy:'Finance Department',currency:'EGP',status:'Sent',items:[{id:'scope',description:'Service',qty:1,unitPrice:1000}],pdfBase64:Buffer.from('Fixture PDF data only').toString('base64')};
  const create=async(extra={})=>(await ok({action:'saveDocument',data:{...base,...extra}})).documents[0];
  const find=async id=>(await state()).documents.find(d=>d.id===id);
  const ledger=()=>app.getClientLedgerState({year:2026,month:12,currency:'EGP',clientId:client.id});
  const send=d=>({action:'sendInvoiceToLedger',id:d.id,version:d.ledgerVersion});
  const invoice=await create();
  assert.equal(invoice.status,'Draft');assert.equal(invoice.ledgerPosted,false);assert.equal(invoice.ledgerExcluded,false);
  assert.equal((await ledger()).entries.filter(e=>e.source==='invoice').length,0,'Save never posts automatically');
  const forgedPaid=await create({status:'Paid'});
  assert.equal(forgedPaid.status,'Draft');assert.equal((await db.prepare('SELECT COUNT(*) n FROM client_financial_transactions').first()).n,0);
  for(const status of ['Sent','Approved','Paid','Rejected','Draft','Partially paid'])assert.equal((await post({action:'setDocumentStatus',id:invoice.id,status,paidAmount:100})).status,400);

  const invoiceBeforeDenied=await db.prepare('SELECT * FROM documents WHERE id=?').bind(invoice.id).first();
  for(const session of [null,{...admin,preview:true},{...admin,clientId:client.id},{...admin,isAdmin:false,permissions:['finance']},{...admin,isAdmin:false,permissions:['quotations']},{...admin,isAdmin:false,roleLabel:'Account Manager',permissions:['invoices']},{...admin,isAdmin:false,roleLabel:'Operation Manager',permissions:['invoices','all_data','finance']},{...admin,isAdmin:false,permissions:['invoices','all_data','finance','users']}]){
    globalThis.sendInvoiceSession=session;
    assert.equal((await post(send(invoice))).status,session===null?401:403);
    assert.deepEqual(await db.prepare('SELECT * FROM documents WHERE id=?').bind(invoice.id).first(),invoiceBeforeDenied);
    assert.equal((await ledger()).entries.filter(e=>e.source==='invoice').length,0);
  }
  globalThis.sendInvoiceSession=admin;
  assert.equal((await post(send(invoice),{origin:'https://other.invalid'})).status,403);
  assert.equal((await post({...send(invoice),version:'invalid'})).status,409);
  const quote=await create({type:'quotation',status:'Draft'});
  assert.equal((await post(send(quote))).status,400);
  await ok({action:'setDocumentStatus',id:quote.id,status:'Approved'});
  assert.equal((await find(quote.id)).status,'Approved','Quotation workflow is unchanged');

  const beforeCount=(await db.prepare('SELECT COUNT(*) n FROM documents').first()).n;
  const simultaneous=await Promise.all([post(send(invoice)),post(send(invoice)),post(send(invoice))]);
  assert.deepEqual(simultaneous.map(r=>r.status),[200,200,200]);
  globalThis.sendInvoiceSession=admin;
  assert.equal((await find(invoice.id)).ledgerPosted,true);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM documents').first()).n,beforeCount);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM client_financial_transactions').first()).n,0,'Posting is not a payment or a manual charge');
  let entries=(await ledger()).entries.filter(e=>e.source==='invoice');
  assert.equal(entries.length,1);assert.equal(entries[0].debitCents,100000);assert.equal(entries[0].clientId,client.id);assert.equal(entries[0].date,'2026-12-23');
  await ok(send(invoice));assert.equal((await ledger()).entries.filter(e=>e.source==='invoice').length,1,'Replay never duplicates debit');

  await ok({action:'saveDocument',data:{...base,id:invoice.id,status:'Draft',items:[{...base.items[0],unitPrice:1200}]}});
  assert.equal((await find(invoice.id)).ledgerPosted,true,'Editing cannot unpost a sent invoice');
  entries=(await ledger()).entries.filter(e=>e.source==='invoice');assert.equal(entries.length,1);assert.equal(entries[0].debitCents,120000);
  assert.equal((await post(send(invoice))).status,409,'Stale total is rejected even on a previously sent invoice');
  assert.equal((await post({action:'saveDocument',data:{...base,id:invoice.id,clientId:other.id}})).status,400);
  assert.equal((await post({action:'saveDocument',data:{...base,id:invoice.id,currency:'USD'}})).status,400);
  for(const unitPrice of [0,-1])assert.equal((await post({action:'saveDocument',data:{...base,id:invoice.id,items:[{...base.items[0],unitPrice}]}})).status,400,'A positive posted debit cannot become zero or a credit');

  const movement={action:'saveTransaction',requestId:crypto.randomUUID(),clientId:client.id,documentId:invoice.id,type:'payment',amountCents:30000,currency:'EGP',date:'2026-12-23',category:'Receipt',description:'Real receipt',paymentMethod:'Cash',reference:'fixture'};
  await app.mutateClientLedger(movement,admin);
  assert.equal((await find(invoice.id)).status,'Partially paid');
  const paidInvoice=await find(invoice.id);
  await ok(send(paidInvoice));assert.equal((await find(invoice.id)).paid,300);
  await ok({action:'saveDocument',data:{...base,id:invoice.id,status:'Paid',items:[{...base.items[0],unitPrice:1200}]}});
  assert.equal((await find(invoice.id)).paid,300,'Editor status cannot invent the remaining payment');
  assert.equal((await find(invoice.id)).remaining,900);
  assert.equal((await post({action:'saveDocument',data:{...base,id:invoice.id,items:[{...base.items[0],unitPrice:200}]}})).status,400,'Cannot reduce total below actual receipts');

  const baseline=await create({items:[{...base.items[0],unitPrice:70}]});
  await db.prepare("UPDATE documents SET status='Sent' WHERE id=?").bind(baseline.id).run();
  const baselineRow=await db.prepare('SELECT created_at FROM documents WHERE id=?').bind(baseline.id).first();
  await db.prepare("INSERT INTO client_ledger_invoice_exclusions VALUES(?,?,'Imported workbook baseline')").bind(baseline.id,baselineRow.created_at).run();
  const excluded=await find(baseline.id);assert.equal(excluded.ledgerExcluded,true);assert.equal(excluded.ledgerPosted,false);
  assert.equal((await post(send(excluded))).status,409,'Historical invoices require deliberate duplicate-accounting confirmation');
  assert.equal((await find(baseline.id)).ledgerExcluded,true);
  await ok({...send(excluded),confirmExcluded:true});
  assert.equal((await find(baseline.id)).ledgerPosted,true);assert.equal((await find(baseline.id)).ledgerExcluded,false);
  assert.equal((await ledger()).entries.filter(e=>e.documentId===baseline.id&&e.source==='invoice').length,1);

  const stale=await create();
  await ok({action:'saveDocument',data:{...base,id:stale.id,clientId:other.id}});
  assert.equal((await post(send(stale))).status,409,'Recipient changes invalidate stale Send To');
  const invalid=await create({date:'2026-02-30'});assert.equal((await post(send(invalid))).status,400);
  const zero=await create({items:[{...base.items[0],unitPrice:0}]});assert.equal((await post(send(zero))).status,400);

  const concurrent=await create();
  globalThis.invoiceBlobHook=async()=>{
    globalThis.invoiceBlobHook=null;
    await ok(send(concurrent));
  };
  assert.equal((await post({action:'saveDocument',data:{...base,id:concurrent.id,clientId:other.id}})).status,409,'A concurrent send blocks a stale edit from moving the debit');
  const afterConcurrent=await find(concurrent.id);assert.equal(afterConcurrent.clientId,client.id);assert.equal(afterConcurrent.ledgerPosted,true);assert.equal(afterConcurrent.pdfKey,concurrent.pdfKey,'Failed edits preserve the saved PDF');

  const editedDuringSave=await create();
  globalThis.invoiceBlobHook=async()=>{
    globalThis.invoiceBlobHook=null;
    await ok({action:'saveDocument',data:{...base,id:editedDuringSave.id,items:[{...base.items[0],unitPrice:1400}]}});
  };
  assert.equal((await post({action:'saveDocument',data:{...base,id:editedDuringSave.id,items:[{...base.items[0],unitPrice:1300}]}})).status,409,'Concurrent total changes cannot be overwritten');
  assert.equal((await find(editedDuringSave.id)).total,1400);

  const historical=await create({items:[{...base.items[0],unitPrice:75}]});
  await db.prepare("UPDATE documents SET status='Paid' WHERE id=?").bind(historical.id).run();
  await db.prepare("INSERT INTO client_ledger_invoice_exclusions SELECT id,created_at,'Workbook baseline' FROM documents WHERE id=?").bind(historical.id).run();
  for(const changes of [{items:[{...base.items[0],unitPrice:80}]},{clientId:other.id},{currency:'USD'}])assert.equal((await post({action:'saveDocument',data:{...base,id:historical.id,items:[{...base.items[0],unitPrice:75}],...changes}})).status,400,'Historical inferred payments retain their real amount and client');
  await ok({action:'saveDocument',data:{...base,id:historical.id,project:'Text correction',items:[{...base.items[0],unitPrice:75}]}});
  assert.equal((await find(historical.id)).paid,75);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM client_financial_transactions WHERE document_id=?').bind(historical.id).first()).n,0,'No invented historical payment row');
  const legacyCredit=await create({items:[{...base.items[0],unitPrice:-20}]});
  await db.prepare("UPDATE documents SET status='Sent' WHERE id=?").bind(legacyCredit.id).run();
  await ok({action:'saveDocument',data:{...base,id:legacyCredit.id,project:'Legacy text correction',items:[{...base.items[0],unitPrice:-20}]}});
  assert.equal((await find(legacyCredit.id)).total,-20,'Existing legacy negative amount remains unchanged');

  const removed=await create();
  await ok(send(removed));
  const archived=await app.archiveStatement('documents','id=?',[removed.id],admin);
  await db.batch([archived,db.prepare('DELETE FROM documents WHERE id=?').bind(removed.id)]);
  assert.equal((await post(send(removed))).status,404);
  const trash=await db.prepare("SELECT id FROM trash_items WHERE source_table='documents' AND source_id=?").bind(removed.id).first();
  await app.restoreTrash(trash.id);
  assert.equal((await ledger()).entries.filter(e=>e.source==='invoice'&&e.documentId===removed.id).length,1,'Restoration restores exactly one existing debit');
  await ok(send(removed));assert.equal((await ledger()).entries.filter(e=>e.source==='invoice'&&e.documentId===removed.id).length,1);

  const staff={...admin,isAdmin:false,roleLabel:'Account Manager',permissions:['invoices']};
  globalThis.sendInvoiceSession=staff;
  const staffInvoice=await create({project:'Created by invoice staff'});
  assert.equal(staffInvoice.status,'Draft');assert.equal(staffInvoice.ledgerPosted,false);
  await ok({action:'saveDocument',data:{...base,id:staffInvoice.id,project:'Edited by invoice staff',status:'Approved'}});
  assert.equal((await find(staffInvoice.id)).project,'Edited by invoice staff');assert.equal((await find(staffInvoice.id)).ledgerPosted,false);
  assert.equal((await post(send(await find(staffInvoice.id)))).status,403,'Invoice creation/edit permission does not grant Send To');

  const financeUser={...staff,roleLabel:'Finance',permissions:['finance']};
  const beforeReceipt=await db.prepare('SELECT * FROM documents WHERE id=?').bind(staffInvoice.id).first();
  await assert.rejects(()=>app.mutateClientLedger({...movement,requestId:crypto.randomUUID(),documentId:staffInvoice.id,amountCents:100000,reference:'receipt-before-send'},financeUser),/sent or approved invoice/);
  // Existing receipts can also be restored or imported; reconciliation must
  // preserve the posting boundary even when a receipt already exists.
  await db.prepare("INSERT INTO client_financial_transactions(client_id,document_id,type,amount,currency,transaction_date,payment_method,source_key,created_by) VALUES(?,?,'payment',1000,'EGP','2026-12-23','Cash','pending-receipt-fixture',1)").bind(client.id,staffInvoice.id).run();
  await app.reconcileInvoicePaymentStatement(staffInvoice.id).run();
  assert.deepEqual(await db.prepare('SELECT * FROM documents WHERE id=?').bind(staffInvoice.id).first(),beforeReceipt,'A receipt must not silently post or change the draft invoice');
  assert.equal((await ledger()).entries.filter(e=>e.source==='invoice'&&e.documentId===staffInvoice.id).length,0);
  const receipt=(await db.prepare('SELECT * FROM client_financial_transactions WHERE document_id=?').bind(staffInvoice.id).all()).results;
  assert.equal(receipt.length,1);assert.equal(receipt[0].amount,1000);
  const ready=await find(staffInvoice.id);assert.equal(ready.paid,1000);assert.equal(ready.remaining,0);assert.equal(ready.ledgerPosted,false);
  assert.equal((await post(send(ready))).status,403,'Recording payment still does not grant staff permission to post');
  globalThis.sendInvoiceSession=admin;
  await ok(send(ready));
  const sent=await find(staffInvoice.id);assert.equal(sent.ledgerPosted,true);assert.equal(sent.status,'Paid');assert.equal(sent.paid,1000);
  assert.equal((await ledger()).entries.filter(e=>e.source==='invoice'&&e.documentId===staffInvoice.id).length,1);
  assert.deepEqual((await db.prepare('SELECT * FROM client_financial_transactions WHERE document_id=?').bind(staffInvoice.id).all()).results,receipt,'Explicit Send To retains the existing receipt without duplication');
});
