import { database } from './database';
import { ensureClientLedger } from './client-ledger';
import { ensureDocumentMetadata } from './document-metadata';
import { parseClientPaymentDay } from './client-payment-schedule';
import { clientTrialDates, inferClientType, retainerFeeForMonth } from './client-engagement';
import { ensureClientEngagementDatabase } from './client-engagement-store';
import type { ClientLedgerAccount } from './client-ledger-types';

export const MONTHLY_FEES_START_DATE = '2026-12-24';
type Row = Record<string, unknown>;
type Candidate = { id: number; name: string; agency: string; status: string; schedule: string; fee: number; start: string; clientType:string; postTrialMonthlyFee:number|null; trialEnabled:number; trialRevision:number; fingerprint: string; legacyFingerprint:string };
type Cycle = { serviceMonth: string; dueDate: string };
const englishMonths = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const arabicMonths = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
export function cairoDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function monthOffset(month: string, offset: number) {
  return new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7))-1+offset, 1)).toISOString().slice(0,7);
}
function validateDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date+'T12:00:00Z')) || new Date(date+'T12:00:00Z').toISOString().slice(0,10)!==date) throw new Error('Invalid billing date.');
}
export function monthlyFeeCycle(serviceMonth: string, day: number): Cycle {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(serviceMonth) || !Number.isInteger(day) || day<1 || day>31) throw new Error('Invalid billing cycle.');
  const dueMonth = day===25 ? monthOffset(serviceMonth,-1) : serviceMonth;
  const lastDay = new Date(Date.UTC(Number(dueMonth.slice(0,4)),Number(dueMonth.slice(5,7)),0)).getUTCDate();
  return { serviceMonth, dueDate: `${dueMonth}-${String(Math.min(day,lastDay)).padStart(2,'0')}` };
}
export function dueMonthlyFeeCycles(day: number, start: string, through: string): Cycle[] {
  validateDate(start); validateDate(through);
  const first = start>MONTHLY_FEES_START_DATE ? start : MONTHLY_FEES_START_DATE;
  const cycles: Cycle[]=[];
  for (let month=first.slice(0,7); month<=monthOffset(through.slice(0,7),1); month=monthOffset(month,1)) {
    const cycle=monthlyFeeCycle(month,day);
    if(cycle.dueDate>=first && cycle.dueDate<=through) cycles.push(cycle);
  }
  return cycles;
}
export function nextMonthlyFeeCycle(day: number, from: string): Cycle {
  validateDate(from);
  for(let month=from.slice(0,7);;month=monthOffset(month,1)) {
    const cycle=monthlyFeeCycle(month,day);
    if(cycle.dueDate>=from) return cycle;
  }
}

// Explicit service months take priority over invoice dates. Legacy day-25
// invoices are next-month fees, as in the imported November/December records.
export function legacyMonthlyInvoiceMatches(invoice: Row, cycle: Cycle, day: number): boolean {
  const date=String(invoice.date || '');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  let descriptions='';
  try { const items=JSON.parse(String(invoice.items_json || '[]')); if(Array.isArray(items)) descriptions=items.map(item=>String(item.description || '')).join(' '); } catch { /* Legacy malformed items use their date conservatively. */ }
  const text=(String(invoice.project || '')+' '+descriptions).toLowerCase();
  const numeric=text.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])\b/);
  if(numeric) return `${numeric[1]}-${numeric[2].padStart(2,'0')}`===cycle.serviceMonth;
  const named=englishMonths.findIndex((month,index)=>new RegExp(`\\b${month}\\b`,'i').test(text) || text.includes(arabicMonths[index]));
  if(named>=0) {
    const explicitYear=text.match(/\b(20\d{2})\b/);
    let year=Number(explicitYear?.[1] || date.slice(0,4));
    if(!explicitYear && named+1-Number(date.slice(5,7)) < -6) year++;
    if(!explicitYear && named+1-Number(date.slice(5,7)) > 6) year--;
    return `${year}-${String(named+1).padStart(2,'0')}`===cycle.serviceMonth;
  }
  // An unlabelled Agency Fees invoice in the same billing window needs review,
  // not an additional automatic invoice. Quotation/other categories are filtered by SQL.
  const inferred=day===25 && Number(date.slice(8,10))>=20 ? monthOffset(date.slice(0,7),1) : date.slice(0,7);
  return inferred===cycle.serviceMonth;
}

let ready: Promise<void>|null=null;
export async function ensureMonthlyFeeInvoices() {
  ready ??= (async()=>{
    await ensureClientLedger();
    await ensureClientEngagementDatabase();
    await ensureDocumentMetadata();
    await database.batch([
      database.prepare(`CREATE TABLE IF NOT EXISTS monthly_fee_schedules (
        client_id INTEGER PRIMARY KEY, start_date TEXT NOT NULL, fingerprint TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
      // Intentionally not cascaded with documents or trash: deleting a bill must
      // never cause the scheduler to recreate the same month's bill.
      database.prepare(`CREATE TABLE IF NOT EXISTS monthly_fee_invoice_cycles (
        client_id INTEGER NOT NULL, service_month TEXT NOT NULL, due_date TEXT NOT NULL,
        document_id INTEGER, document_created_at TEXT NOT NULL DEFAULT '', document_code TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL CHECK(outcome IN ('created','existing')), run_token TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(client_id,service_month))`),
      database.prepare('CREATE TABLE IF NOT EXISTS monthly_fee_guard(value INTEGER CONSTRAINT monthly_fee_changed CHECK(value=1))'),
    ]);
  })();
  try { await ready; } catch(error) { ready=null; throw error; }
}

const candidateSql=`SELECT c.id,COALESCE(NULLIF(c.company_name,''),c.name) AS name,
  COALESCE(p.agency_key,c.agency_key,'fmg') AS agency,COALESCE(p.status,c.lifecycle_status,'prospect') AS status,
  COALESCE(p.payment_schedule,c.payment_schedule,'') AS schedule,COALESCE(p.monthly_fee_cents,CAST(ROUND(c.monthly_fee*100) AS INTEGER),0) AS fee,
  COALESCE(p.start_date,c.start_date,'') AS start,
  c.client_type AS clientType,c.post_trial_monthly_fee AS postTrialMonthlyFee,c.trial_enabled AS trialEnabled,c.trial_revision AS trialRevision,
  json_array(COALESCE(p.agency_key,c.agency_key,'fmg'),COALESCE(p.status,c.lifecycle_status,'prospect'),COALESCE(p.payment_schedule,c.payment_schedule,''),
    COALESCE(p.monthly_fee_cents,CAST(ROUND(c.monthly_fee*100) AS INTEGER),0),COALESCE(p.start_date,c.start_date,'')) AS legacyFingerprint,
  json_array(COALESCE(p.agency_key,c.agency_key,'fmg'),COALESCE(p.status,c.lifecycle_status,'prospect'),COALESCE(p.payment_schedule,c.payment_schedule,''),
    COALESCE(p.monthly_fee_cents,CAST(ROUND(c.monthly_fee*100) AS INTEGER),0),COALESCE(p.start_date,c.start_date,''),
    c.client_type,c.post_trial_monthly_fee,c.trial_enabled,c.trial_revision,c.trial_enabled_at) AS fingerprint
  FROM clients c LEFT JOIN client_ledger_profiles p ON p.client_id=c.id`;
const invoiceSnapshotSql=`SELECT id,created_at,date,project,items_json,generated_code FROM documents
  WHERE client_id=? AND category_id=? AND type='invoice' ORDER BY id`;
function isEligible(client: Candidate) {
  if(client.start) { try { validateDate(client.start); } catch { return false; } }
  const trial=Boolean(client.trialEnabled) && clientTrialDates(client.start)!==null;
  const postFee=client.postTrialMonthlyFee===null ? 0 : Math.round(client.postTrialMonthlyFee*100);
  return inferClientType(client.clientType,client.fee/100)==='retainer' && client.status==='active'
    && Number.isSafeInteger(client.fee) && client.fee>=0 && client.fee<=100_000_000_000
    && (!client.trialEnabled || (trial && client.postTrialMonthlyFee!==null && Number.isSafeInteger(postFee) && postFee>=0 && postFee<=100_000_000_000))
    && (client.fee>0 || trial && postFee>0)
    && ['fmg','digital_empire'].includes(client.agency) && parseClientPaymentDay(client.schedule)!==null;
}
function cycleFeeCents(client:Candidate,serviceMonth:string) {
  return Math.round(retainerFeeForMonth({clientType:inferClientType(client.clientType,client.fee/100),startDate:client.start,
    monthlyFee:client.fee/100,postTrialMonthlyFee:client.postTrialMonthlyFee,trialEnabled:Boolean(client.trialEnabled)},serviceMonth)*100);
}

export async function runMonthlyFeeInvoices(asOf=cairoDate()) {
  validateDate(asOf);
  if(asOf<MONTHLY_FEES_START_DATE) return {date:asOf,created:0,existing:0,errors:0};
  await ensureMonthlyFeeInvoices();
  const categories=(await database.prepare("SELECT id,prefix FROM categories WHERE UPPER(TRIM(prefix))='AF'").all<{id:number;prefix:string}>()).results;
  if(categories.length!==1) throw new Error('Monthly invoices require exactly one Agency Fees category (AF).');
  const category=categories[0];
  const clients=(await database.prepare(candidateSql).all<Candidate>()).results;
  const result={date:asOf,created:0,existing:0,errors:0};
  await database.batch(clients.map(client=>{
    if(!isEligible(client)) return database.prepare('UPDATE monthly_fee_schedules SET active=0,updated_at=CURRENT_TIMESTAMP WHERE client_id=? AND active=1').bind(client.id);
    const start=client.start>asOf ? client.start : asOf;
    // Upgrading an unchanged, unconfigured legacy schedule must not discard its
    // enrolled catch-up period just because trial fields now join the snapshot.
    const legacyEquivalent=client.trialEnabled ? '' : client.legacyFingerprint;
    return database.prepare(`INSERT INTO monthly_fee_schedules(client_id,start_date,fingerprint) VALUES(?,?,?)
      ON CONFLICT(client_id) DO UPDATE SET start_date=CASE WHEN (fingerprint<>excluded.fingerprint AND fingerprint<>?) OR active=0 THEN excluded.start_date ELSE start_date END,
      fingerprint=excluded.fingerprint,active=1,updated_at=CURRENT_TIMESTAMP`).bind(client.id,start,client.fingerprint,legacyEquivalent);
  }));
  const [scheduleRows,cycleRows]=await database.batch([
    database.prepare('SELECT client_id,start_date FROM monthly_fee_schedules'),
    database.prepare('SELECT client_id,service_month FROM monthly_fee_invoice_cycles'),
  ]);
  const schedules=new Map(scheduleRows.rows.map(row=>[Number(row.client_id),String(row.start_date)]));
  const completed=new Set(cycleRows.rows.map(row=>`${row.client_id}:${row.service_month}`));
  for(const client of clients) {
    if(!isEligible(client)) continue;
    // Enrol today, never catch up pre-enrolment history. Re-activation and changes
    // begin a new schedule today; recorded client/month cycles remain immutable.
    const day=parseClientPaymentDay(client.schedule)!;
    for(const cycle of dueMonthlyFeeCycles(day,schedules.get(client.id)!,asOf)) {
      if(completed.has(`${client.id}:${cycle.serviceMonth}`)) continue;
      const feeCents=cycleFeeCents(client,cycle.serviceMonth);
      if(feeCents<=0) continue;
      try {
        const previous=(await database.prepare(invoiceSnapshotSql).bind(client.id,category.id).all()).results;
        const claimed=(await database.prepare('SELECT document_id FROM monthly_fee_invoice_cycles WHERE client_id=?').bind(client.id).all<{document_id:number|null}>()).results;
        const existing=previous.find(invoice=>!claimed.some(record=>record.document_id===invoice.id) && legacyMonthlyInvoiceMatches(invoice,cycle,day));
        const token=crypto.randomUUID();
        const fee=feeCents/100;
        const label=`${englishMonths[Number(cycle.serviceMonth.slice(5,7))-1]} ${cycle.serviceMonth.slice(0,4)}`;
        const items=JSON.stringify([{id:crypto.randomUUID(),date:cycle.dueDate,description:`Monthly Fees - ${label}`,qty:1,unit:'Month',unitPrice:fee,kind:'custom',catalogId:null,includedServices:[],inputs:[],outputs:[],appliesTo:'',bundleTotal:null}]);
        const clientPart=client.name.trim().replace(/[^A-Za-z0-9\u0600-\u06FF]+/g,'-').replace(/^-|-$/g,'') || 'CLIENT';
        const fingerprint=JSON.stringify(previous.map(row=>[row.id,row.created_at,row.date,row.project,row.items_json,row.generated_code]));
        const createdPredicate="EXISTS(SELECT 1 FROM monthly_fee_invoice_cycles WHERE run_token=? AND outcome='created')";
        const statements=[
          database.prepare(`INSERT INTO monthly_fee_guard SELECT CASE WHEN EXISTS(SELECT 1 FROM categories WHERE id=? AND prefix=?) AND EXISTS(SELECT 1 FROM (${candidateSql}) WHERE id=? AND fingerprint=?)
            AND (SELECT json_group_array(json_array(id,created_at,date,project,items_json,generated_code)) FROM (${invoiceSnapshotSql}))=? THEN 1 ELSE 0 END`)
            .bind(category.id,category.prefix,client.id,client.fingerprint,client.id,category.id,fingerprint),
          database.prepare(`INSERT OR IGNORE INTO monthly_fee_invoice_cycles(client_id,service_month,due_date,document_id,document_created_at,document_code,outcome,run_token)
            VALUES(?,?,?,?,?,?,?,?)`).bind(client.id,cycle.serviceMonth,cycle.dueDate,existing?.id ?? null,existing?.created_at || '',existing?.generated_code || '',existing?'existing':'created',token),
          database.prepare(`UPDATE categories SET counter=counter+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND ${createdPredicate}`).bind(category.id,token),
          database.prepare(`INSERT INTO documents(type,company_key,generated_code,client_id,category_id,date,valid_until,prepared_by,currency,project,status,items_json,subtotal,discount,tax,total,payment_terms,notes_exclusions,pdf_key,created_by_user_id,created_by_name)
            SELECT 'invoice',?,? || '-' || prefix || printf('%04d',counter),?,id,?,?,'Finance Department','EGP',?,'Draft',?,?,0,0,?,?,?,'',NULL,'FMG Monthly Billing'
            FROM categories WHERE id=? AND ${createdPredicate}`)
            .bind(client.agency,clientPart,client.id,cycle.dueDate,cycle.dueDate,`Monthly Fees - ${label}`,items,fee,fee,
              `Payment due ${cycle.dueDate}${day===25?' · advance payment for '+label:''}.`,
              `Monthly agency fees for ${label}. Payment group: day ${day}${day===25?' (paid in the previous month)':''}.`,category.id,token),
          database.prepare(`UPDATE monthly_fee_invoice_cycles SET document_id=last_insert_rowid(),
            document_created_at=(SELECT created_at FROM documents WHERE id=last_insert_rowid()),document_code=(SELECT generated_code FROM documents WHERE id=last_insert_rowid())
            WHERE run_token=? AND outcome='created'`).bind(token),
          database.prepare('DELETE FROM monthly_fee_guard'),
          database.prepare('SELECT document_id,outcome FROM monthly_fee_invoice_cycles WHERE run_token=?').bind(token),
        ];
        const saved=await database.batch(statements);
        const row=saved.at(-1)?.rows[0];
        if(row?.outcome==='created') result.created++;
        if(row?.outcome==='existing') result.existing++;
      } catch(error) {
        // Concurrent creation/profile edits are retried from a new snapshot by
        // the next daily run. Completed cycles are already uniquely recorded.
        if(/monthly_fee_changed/.test(String(error)) && await database.prepare('SELECT 1 FROM monthly_fee_invoice_cycles WHERE client_id=? AND service_month=?').bind(client.id,cycle.serviceMonth).first()) continue;
        result.errors++;
        console.error('Monthly invoice could not be prepared', {clientId:client.id,serviceMonth:cycle.serviceMonth});
      }
    }
  }
  return result;
}

export async function monthlyFeeSummary(accounts: ClientLedgerAccount[], asOf=cairoDate()) {
  validateDate(asOf);
  await ensureMonthlyFeeInvoices();
  // Read the same canonical terms used by the generator. The visible finance
  // fee can be a current-month projection, not the trial's original base fee.
  const visible=new Set(accounts.map(account=>account.clientId));
  const eligible=(await database.prepare(candidateSql).all<Candidate>()).results.filter(client=>visible.has(client.id) && isEligible(client));
  const completed=(await database.prepare('SELECT client_id,service_month FROM monthly_fee_invoice_cycles').all()).results;
  const dates=eligible.flatMap(client=>{
    const day=parseClientPaymentDay(client.schedule)!;
    let cycle=nextMonthlyFeeCycle(day,client.start>asOf?client.start:asOf);
    while(true) {
      if(completed.some(row=>row.client_id===client.id && row.service_month===cycle.serviceMonth)) {cycle=monthlyFeeCycle(monthOffset(cycle.serviceMonth,1),day);continue;}
      const feeCents=cycleFeeCents(client,cycle.serviceMonth);
      if(feeCents>0) return [{client,cycle,feeCents}];
      const dates=clientTrialDates(client.start);
      if(client.trialEnabled && dates && Number(client.postTrialMonthlyFee)>0 && cycle.serviceMonth<dates.feeEffectiveDate.slice(0,7)) {
        cycle=monthlyFeeCycle(dates.feeEffectiveDate.slice(0,7),day);continue;
      }
      return [];
    }
  });
  const nextDueDate=dates.map(item=>item.cycle.dueDate).sort()[0] || '';
  const next=dates.filter(item=>item.cycle.dueDate===nextDueDate);
  const recent=(await database.prepare(`SELECT x.client_id AS clientId,x.service_month AS serviceMonth,x.due_date AS dueDate,
    x.document_id AS documentId,x.document_code AS code,x.outcome,EXISTS(SELECT 1 FROM documents d WHERE d.id=x.document_id AND d.created_at=x.document_created_at AND d.generated_code=x.document_code) AS available
    FROM monthly_fee_invoice_cycles x ORDER BY x.due_date DESC,x.client_id LIMIT 30`).all()).results;
  return {startDate:MONTHLY_FEES_START_DATE,eligibleClients:eligible.length,monthlyTotalCents:eligible.reduce((sum,client)=>sum+cycleFeeCents(client,asOf.slice(0,7)),0),
    nextDueDate,nextDueCount:next.length,nextDueTotalCents:next.reduce((sum,item)=>sum+item.feeCents,0),recent};
}
