import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Explicit one-time import. This module never reads credentials or runs on application startup.
// Call after ensureClientLedger(), using the reviewed manifest and the supplied original workbook.
export async function verifyLedgerSource(manifest) {
  const bytes=await readFile(manifest.source.path);
  if(createHash('sha256').update(bytes).digest('hex')!==manifest.source.sha256) throw new Error('The workbook changed after review. Reconcile it again before importing.');
  return true;
}

function validateManifest(data) {
  if(data.version!==1 || data.currency!=='EGP' || !Number.isInteger(data.year) || !Array.isArray(data.accounts) || !Array.isArray(data.monthlyPlans)) throw new Error('Unsupported ledger import manifest.');
  const totals={opening:0,debit:0,credit:0,balance:0};
  const names=new Set(),sourceKeys=new Set(),planKeys=new Set();
  const date=v=>v===null || v==='' || (typeof v==='string' && /^20\d{2}-\d{2}-\d{2}$/.test(v) && new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v);
  const cents=v=>Number.isSafeInteger(v)&&Math.abs(v)<=100_000_000_000;
  for(const account of data.accounts) {
    if(!account.name || names.has(account.name) || !date(account.openingDate) || !cents(account.openingCents)) throw new Error('Invalid or duplicate client opening.');
    names.add(account.name); totals.opening+=account.openingCents;
    let debit=0,credit=0;
    for(const row of account.entries) {
      if(!date(row.date) || !cents(row.debitCents) || !cents(row.creditCents) || !row.sourceKey || sourceKeys.has(row.sourceKey)) throw new Error('Invalid or duplicate source movement.');
      sourceKeys.add(row.sourceKey);debit+=row.debitCents;credit+=row.creditCents;
    }
    if(debit!==account.totalsCents.debit || credit!==account.totalsCents.credit || account.openingCents+debit-credit!==account.totalsCents.balance) throw new Error('Client ledger does not reconcile: '+account.name);
    totals.debit+=debit;totals.credit+=credit;
  }
  totals.balance=totals.opening+totals.debit-totals.credit;
  for(const key of Object.keys(totals)) if(totals[key]!==data.totalsCents[key]) throw new Error('Home reconciliation failed: '+key);
  for(const plan of data.monthlyPlans) {
    const key=plan.accountName+':'+plan.year+':'+plan.month;
    if(!names.has(plan.accountName)||plan.year!==data.year||!Number.isInteger(plan.month)||plan.month<1||plan.month>12||!cents(plan.amountCents)||plan.amountCents<0||planKeys.has(key)) throw new Error('Invalid or duplicate monthly plan.');
    planKeys.add(key);
  }
  return totals;
}

export async function importClientLedger(db, data, {apply=false}={}) {
  const totals=validateManifest(data);
  const importKey='client-ledger-v1:'+data.source.sha256;
  const existingTable=(await db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='client_ledger_imports'")).rows.length;
  if(existingTable && (await db.execute({sql:'SELECT import_key FROM client_ledger_imports WHERE import_key=?',args:[importKey]})).rows.length) return {alreadyImported:true,importKey};
  const clients=(await db.execute('SELECT id,name,company_name,created_at FROM clients ORDER BY id')).rows;
  const invoices=(await db.execute("SELECT id,created_at FROM documents WHERE type='invoice' ORDER BY id")).rows;
  const payments=Number((await db.execute('SELECT COUNT(*) AS count FROM client_financial_transactions')).rows[0].count);
  if(payments!==0) throw new Error('Existing payments need reconciliation before the workbook baseline can be imported. No records were changed.');
  const maxClientId=clients.reduce((n,c)=>Math.max(n,Number(c.id)),0);
  const normalized=s=>String(s||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/[^a-z0-9\u0600-\u06ff]/g,'');
  const mappings=[];let nextId=maxClientId;
  for(const account of data.accounts) {
    let id=account.clientId;
    if(id!==null) {
      const client=clients.find(c=>Number(c.id)===id);
      if(!client || ![client.name,client.company_name].some(name=>normalized(name)===normalized(account.existingName))) throw new Error('Reviewed client mapping changed: '+account.name);
    } else {
      const matches=clients.filter(c=>[c.name,c.company_name].some(name=>normalized(name)===normalized(account.name)));
      if(matches.length>1) throw new Error('Ambiguous new client: '+account.name);
      id=matches.length?Number(matches[0].id):++nextId;
    }
    if(mappings.some(m=>m.clientId===id)) throw new Error('Two workbook accounts map to one system client.');
    mappings.push({name:account.name,clientId:id,create:!clients.some(c=>Number(c.id)===id)});
  }
  const rowCount=data.accounts.reduce((n,a)=>n+a.entries.length,0);
  const summary={alreadyImported:false,importKey,clients:mappings.length,newClients:mappings.filter(m=>m.create).map(m=>m.name),rows:rowCount,openingRows:data.accounts.length,monthlyPlans:data.monthlyPlans.length,excludedInvoices:invoices.length,totalsCents:totals,mappings};
  if(!apply)return summary;
  if(!existingTable)throw new Error('Initialize the new ledger schema before applying this explicit import.');
  if(Number((await db.execute('SELECT COUNT(*) AS count FROM client_ledger_history')).rows[0].count)>0 || Number((await db.execute('SELECT COUNT(*) AS count FROM client_ledger_profiles')).rows[0].count)>0 || Number((await db.execute('SELECT COUNT(*) AS count FROM client_monthly_retainers')).rows[0].count)>0) throw new Error('New finance records exist. Import stopped rather than overwrite them.');
  const undatedCount=data.accounts.flatMap(a=>a.entries).filter(r=>!r.date&&(r.debitCents!==0||r.creditCents!==0)).length;
  const notes=[
    'تمت مطابقة الأرصدة مع Home في ملف 2026. الجداول الجانبية المكررة غير مضافة إلى الحسابات.',
    'التسويات السالبة والصفوف ذات القيمة صفر محفوظة كما هي في المصدر.',
    `يوجد ${undatedCount} حركات بمبالغ دون تاريخ في الشيت؛ تظهر في السنة كاملة، ولا تُنسب لشهر افتراضي.`,
    'الفواتير الموجودة وقت النقل مستبعدة لمنع التكرار. الجديد يدخل بعد Sent أو Approved؛ الكوتيشن والمسودات لا تضيف مديونية.',
    'خطة الاشتراكات تقديرية ولا تضيف Debit تلقائيًا. اختلاف الخطة عن الرسوم الحالية محفوظ كما في الشيت.',
  ];
  const statements=[
    'CREATE TABLE IF NOT EXISTS client_ledger_import_guard(value INTEGER CONSTRAINT client_ledger_import_changed CHECK(value=1))',
    {sql:`INSERT INTO client_ledger_import_guard SELECT CASE WHEN (SELECT COALESCE(MAX(id),0) FROM clients)=?
      AND (SELECT COUNT(*) FROM clients)=? AND (SELECT COUNT(*) FROM client_financial_transactions)=0
      AND (SELECT COUNT(*) FROM client_ledger_history)=0 AND (SELECT COUNT(*) FROM client_ledger_profiles)=0
      AND (SELECT COUNT(*) FROM client_monthly_retainers)=0
      AND (SELECT json_group_array(json_array(id,created_at)) FROM (SELECT id,created_at FROM documents WHERE type='invoice' ORDER BY id))=?
      THEN 1 ELSE 0 END`,args:[maxClientId,clients.length,JSON.stringify(invoices.map(d=>[d.id,d.created_at]))]},
  ];
  for(const account of data.accounts) {
    const mapping=mappings.find(m=>m.name===account.name);const id=mapping.clientId,p=account.profile;
    if(mapping.create)statements.push({sql:"INSERT INTO clients(id,name,company_name,owner_name,phone) VALUES (?,?,?,'','')",args:[id,account.name,account.name]});
    statements.push({sql:`INSERT INTO client_ledger_profiles(client_id,agency_key,status,activity,start_date,payment_schedule,monthly_fee_cents,contract_status,relationship_stage,notes,imported)
      VALUES (?,?,?,?,?,?,?,?,?,?,1)`,args:[id,p.agencyKey,p.status,p.activity||'',p.startDate||'',p.paymentSchedule||'',p.monthlyFeeCents,p.contractStatus||'',p.relationshipStage||'',p.notes||'']});
    const insertRow=(row,isOpening)=>({sql:`INSERT INTO client_ledger_history(client_id,date,reporting_year,currency,category,description,debit_cents,credit_cents,is_opening,reference,payment_method,source_file,source_sheet,source_row,source_key)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,args:[id,row.date||'',data.year,data.currency,row.category||'',row.description||'',row.debitCents,row.creditCents,isOpening?1:0,'','',path.basename(data.source.path),account.sheet,row.sourceRow,importKey+':'+row.sourceKey]});
    statements.push(insertRow({date:account.openingDate,category:'Opening',description:'Opening Balance',debitCents:account.openingCents,creditCents:0,sourceRow:4,sourceKey:account.sheet+':opening'},true));
    for(const row of account.entries)statements.push(insertRow(row,false));
  }
  for(const plan of data.monthlyPlans){const clientId=mappings.find(m=>m.name===plan.accountName).clientId;statements.push({sql:`INSERT INTO client_monthly_retainers(client_id,year,month,amount,status,notes,source_key) VALUES (?,?,?,?,'planned',?,?)`,args:[clientId,plan.year,plan.month,plan.amountCents/100,'Monthly Clients · '+plan.sourceLabel+' · row '+plan.sourceRow,importKey+':'+plan.sourceKey]});}
  for(const invoice of invoices)statements.push({sql:'INSERT INTO client_ledger_invoice_exclusions(document_id,document_created_at,reason) VALUES (?,?,?)',args:[invoice.id,invoice.created_at,'ضمن أساس الشيت المستورد؛ مستبعد لتجنب تكرار المديونية.']});
  statements.push({sql:'INSERT INTO client_ledger_imports(import_key,source_file,client_count,row_count,excluded_count,notes_json) VALUES (?,?,?,?,?,?)',args:[importKey,path.basename(data.source.path),mappings.length,rowCount,invoices.length,JSON.stringify(notes)]});
  statements.push('DELETE FROM client_ledger_import_guard');
  await db.batch(statements,'write');
  const actual=(await db.execute(`SELECT SUM(CASE WHEN is_opening=1 THEN debit_cents-credit_cents ELSE 0 END) AS opening,
    SUM(CASE WHEN is_opening=0 THEN debit_cents ELSE 0 END) AS debit,SUM(CASE WHEN is_opening=0 THEN credit_cents ELSE 0 END) AS credit,
    SUM(debit_cents-credit_cents) AS balance FROM client_ledger_history`)).rows[0];
  for(const key of Object.keys(totals))if(Number(actual[key])!==totals[key])throw new Error('POST-IMPORT RECONCILIATION FAILED: '+key);
  return {...summary,applied:true};
}
