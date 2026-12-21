import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { importClientLedger } from '../scripts/import-client-ledger.mjs';

async function fixture() {
 const db=createClient({url:'file::memory:'});
 await db.batch([
  "CREATE TABLE clients(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,company_name TEXT,owner_name TEXT NOT NULL,phone TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  "INSERT INTO clients(id,name,company_name,owner_name,phone) VALUES (1,'Existing Brand','Existing Brand','','')",
  "CREATE TABLE documents(id INTEGER PRIMARY KEY,type TEXT,created_at TEXT)",
  "INSERT INTO documents VALUES(11,'invoice','2026-01-01'),(12,'quotation','2026-01-01')",
  'CREATE TABLE client_financial_transactions(id INTEGER PRIMARY KEY,amount REAL)',
  `CREATE TABLE client_ledger_history(id INTEGER PRIMARY KEY,client_id INTEGER,date TEXT,reporting_year INTEGER,currency TEXT,category TEXT,description TEXT,debit_cents INTEGER,credit_cents INTEGER,is_opening INTEGER,reference TEXT,payment_method TEXT,source_file TEXT,source_sheet TEXT,source_row INTEGER,source_key TEXT UNIQUE)`,
  `CREATE TABLE client_ledger_profiles(client_id INTEGER PRIMARY KEY,agency_key TEXT,status TEXT,activity TEXT,start_date TEXT,payment_schedule TEXT,monthly_fee_cents INTEGER,contract_status TEXT,relationship_stage TEXT,notes TEXT,imported INTEGER)`,
  'CREATE TABLE client_ledger_invoice_exclusions(document_id INTEGER,document_created_at TEXT,reason TEXT,PRIMARY KEY(document_id,document_created_at))',
  'CREATE TABLE client_ledger_imports(import_key TEXT PRIMARY KEY,source_file TEXT,client_count INTEGER,row_count INTEGER,excluded_count INTEGER,notes_json TEXT)',
  'CREATE TABLE client_monthly_retainers(client_id INTEGER,year INTEGER,month INTEGER,amount REAL,status TEXT,notes TEXT,source_key TEXT,UNIQUE(client_id,year,month))',
 ],'write');
 const profile={status:'active',agencyKey:'fmg',activity:'Fixture',startDate:null,paymentSchedule:'Monthly',monthlyFeeCents:10000,contractStatus:'',relationshipStage:'',notes:''};
 const data={version:1,source:{sha256:'fixture-source',path:'C:/fixture.xlsx'},year:2026,currency:'EGP',totalsCents:{opening:2000,debit:12000,credit:8500,balance:5500},accounts:[
  {name:'Existing Brand',sheet:'Brand',clientId:1,existingName:'Existing Brand',profile,openingDate:'2026-01-01',openingCents:2000,totalsCents:{debit:12000,credit:8500,balance:5500},entries:[
    {sourceKey:'row5',sourceRow:5,date:'2026-01-02',category:'Monthly',description:'Fee',debitCents:15000,creditCents:0},
    {sourceKey:'row6',sourceRow:6,date:'2026-01-03',category:'Adjustment',description:'Discount',debitCents:-3000,creditCents:0},
    {sourceKey:'row7',sourceRow:7,date:null,category:'Paid',description:'',debitCents:0,creditCents:8500},
    {sourceKey:'row8',sourceRow:8,date:'2026-01-04',category:'Shoot',description:'Included shoot',debitCents:0,creditCents:0},
  ]},
  {name:'New Brand',sheet:'New',clientId:null,existingName:null,profile,openingDate:'2026-01-01',openingCents:0,totalsCents:{debit:0,credit:0,balance:0},entries:[]},
 ],monthlyPlans:[{accountName:'Existing Brand',year:2026,month:1,amountCents:10000,sourceLabel:'Existing Brand',sourceRow:3,sourceKey:'plan1'}]};
 return {db,data};
}

test('Client ledger import reconciles source rows, signed/zero/undated values and excludes old invoices once',async()=>{
 const {db,data}=await fixture();
 try{
  const preview=await importClientLedger(db,data);
  assert.equal(preview.rows,4);assert.equal(preview.excludedInvoices,1);assert.deepEqual(preview.newClients,['New Brand']);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM client_ledger_history')).rows[0].n,0,'Preview writes nothing');
  const applied=await importClientLedger(db,data,{apply:true});assert.equal(applied.applied,true);
  const rows=(await db.execute('SELECT * FROM client_ledger_history ORDER BY id')).rows;
  assert.equal(rows.length,6);assert.equal(rows.find(r=>r.source_row===6).debit_cents,-3000);assert.equal(rows.find(r=>r.source_row===7).date,'');assert.equal(rows.find(r=>r.source_row===7).description,'');
  assert.equal(rows.find(r=>r.source_row===8).debit_cents,0);
  assert.deepEqual((await db.execute('SELECT document_id FROM client_ledger_invoice_exclusions')).rows.map(r=>r.document_id),[11]);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM client_financial_transactions')).rows[0].n,0,'Historical credit does not become a second new payment');
  await db.execute("INSERT INTO documents VALUES(13,'invoice','2026-12-22')");
  await db.execute('DELETE FROM client_ledger_history WHERE source_row=6');
  assert.equal((await importClientLedger(db,data,{apply:true})).alreadyImported,true,'Retry must not restore a deliberately deleted source row or exclude future invoices');
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM client_ledger_history')).rows[0].n,5);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM client_ledger_invoice_exclusions')).rows[0].n,1);
 }finally{db.close();}
});

test('Client ledger import stops before writing when financial totals, mappings or existing payments conflict',async()=>{
 const {db,data}=await fixture();
 try{
  const bad=structuredClone(data);bad.accounts[0].entries[0].debitCents++;
  await assert.rejects(importClientLedger(db,bad,{apply:true}),/reconcile/);
  const wrong=structuredClone(data);wrong.accounts[0].existingName='Unrelated Client';
  await assert.rejects(importClientLedger(db,wrong,{apply:true}),/mapping changed/);
  await db.execute('INSERT INTO client_financial_transactions VALUES (1,10)');
  await assert.rejects(importClientLedger(db,data,{apply:true}),/payments need reconciliation/);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM client_ledger_history')).rows[0].n,0);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM clients')).rows[0].n,1);
 }finally{db.close();}
});
