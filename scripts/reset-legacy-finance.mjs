import {createClient} from '@libsql/client';
import nextEnv from '@next/env';
const {loadEnvConfig}=nextEnv;
import {pathToFileURL} from 'node:url';

export async function resetLegacyFinance(db,apply=false) {
 const names=new Set((await db.execute("SELECT name FROM sqlite_master WHERE type='table'")).rows.map(r=>r.name));
 const has=t=>names.has(t);
 const count=async(t,where='1=1')=>has(t)?Number((await db.execute(`SELECT COUNT(*) AS n FROM ${t} WHERE ${where}`)).rows[0].n):0;
 const before={legacyTransactions:await count('client_financial_transactions'),retainers:await count('client_monthly_retainers'),paidInvoices:await count('documents',"type='invoice' AND status IN ('Paid','Partially paid')"),treasuryEntries:await count('treasury_entries')};
 if(!apply)return {mode:'inspect',...before};
 const statements=[];
 if(has('client_financial_transactions'))statements.push('DELETE FROM client_financial_transactions');
 if(has('client_monthly_retainers'))statements.push('DELETE FROM client_monthly_retainers');
 if(has('documents'))statements.push("UPDATE documents SET status='Sent',updated_at=CURRENT_TIMESTAMP WHERE type='invoice' AND status IN ('Paid','Partially paid')");
 if(has('clients')){const columns=(await db.execute('PRAGMA table_info(clients)')).rows.map(r=>r.name);if(columns.includes('monthly_fee'))statements.push("UPDATE clients SET monthly_fee=0,payment_schedule=''");}
 const cleanDocument=row=>{if(row?.type==='invoice'){if(['Paid','Partially paid'].includes(row.status))row.status='Sent';for(const k of ['paid','credited','refunded'])if(k in row)row[k]=0;if('remaining' in row)row.remaining=row.total;}return row;};
 if(has('deleted_document_history'))for(const r of (await db.execute('SELECT id,snapshot_json FROM deleted_document_history')).rows){const saved=cleanDocument(JSON.parse(r.snapshot_json));statements.push({sql:'UPDATE deleted_document_history SET snapshot_json=? WHERE id=?',args:[JSON.stringify(saved),r.id]});}
 if(has('trash_items')){
  statements.push("DELETE FROM trash_items WHERE source_table IN ('client_financial_transactions','client_monthly_retainers')");
  for(const r of (await db.execute("SELECT id,source_table,snapshot_json FROM trash_items WHERE source_table IN ('documents','clients')")).rows){const snap=JSON.parse(r.snapshot_json);if(r.source_table==='documents')cleanDocument(snap.row);if(r.source_table==='clients'){snap.row.monthly_fee=0;snap.row.payment_schedule='';}if(snap.children){delete snap.children.client_financial_transactions;delete snap.children.client_monthly_retainers;}if(snap.links)snap.links=snap.links.filter(l=>!['client_financial_transactions','client_monthly_retainers'].includes(l.table));statements.push({sql:'UPDATE trash_items SET snapshot_json=? WHERE id=?',args:[JSON.stringify(snap),r.id]});}
 }
 // New treasury entries are deliberately untouched: this only removes legacy finance.
 if(statements.length)await db.batch(statements,'write');
 return {mode:'applied',before,after:{legacyTransactions:await count('client_financial_transactions'),retainers:await count('client_monthly_retainers'),paidInvoices:await count('documents',"type='invoice' AND status IN ('Paid','Partially paid')"),treasuryEntries:await count('treasury_entries')}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 loadEnvConfig(process.cwd(),false,{info(){},error(){}});
 const apply=process.argv.includes('--apply');if(apply&&!process.argv.includes('--reset-invoice-payments'))throw new Error('Explicit --reset-invoice-payments required.');
 const db=createClient({url:process.env.TURSO_DATABASE_URL,authToken:process.env.TURSO_AUTH_TOKEN,intMode:'number'});
 try{console.log(JSON.stringify(await resetLegacyFinance(db,apply)));}catch{console.error('Legacy finance reset failed; no credentials have been logged.');process.exitCode=1;}finally{db.close();}
}
