import test, {before} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile, readdir} from 'node:fs/promises';
import {build} from 'esbuild';

// Each fixture imports its own bundled database module and opens only an in-memory
// SQLite connection. No environment file, production service or notice is used.
let fixtureNumber = 0;
before(async () => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work', {recursive:true});
  await build({stdin:{contents:"export * from './app/lib/monthly-fee-invoices'; export {parseClientPaymentDay} from './app/lib/client-payment-schedule'; export {GET} from './app/api/state/route'; export {database} from './app/lib/database'; export {getClientLedgerState} from './app/lib/client-ledger';",resolveDir:process.cwd()},outfile:'work/monthly-fee-invoices-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-monthly-services',setup(b){
    b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));
    b.onResolve({filter:/document-notices$/},()=>({path:'notice',namespace:'fixture'}));
    b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='auth'?"export async function getSession(){return {userId:1,username:'fixture-admin',displayName:'Fixture admin',isAdmin:true,permissions:[],clientId:null}} export async function requireAuth(){return null}":path==='notice'?"export async function notifyDocumentCreated(id){globalThis.monthlyFeeNotices.push(id)}":"export async function put(){throw new Error('Monthly billing must not upload files')} export async function get(){throw new Error('Monthly billing must not read files')} export async function del(){}"}));
  }}]});
});

async function fixture() {
  const app = await import(`../work/monthly-fee-invoices-test.mjs?fixture=${++fixtureNumber}`);
  const db = app.database;
  globalThis.monthlyFeeNotices = [];
  for (const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()) {
    for (const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(s=>s.trim())) await db.prepare(sql).run();
  }
  await db.prepare("INSERT INTO auth_users(id,username,role_label,password_hash,password_salt,password_iterations,is_admin) VALUES(1,'fixture-admin','Administrator','fixture','fixture',1,1)").run();
  const initial = await app.GET(new Request('https://fixture.test/api/state'));
  assert.equal(initial.status,200,await initial.text());
  await app.ensureMonthlyFeeInvoices();
  const af = await db.prepare("SELECT id,counter FROM categories WHERE prefix='AF'").first();
  assert.ok(af);
  const rows = async sql => (await db.prepare(sql).all()).results;
  const count = async table => Number((await db.prepare(`SELECT COUNT(*) n FROM ${table}`).first()).n);
  const client = async ({day=25, fee=40000, status='active', start='', profile=true, directoryFee=999, directoryStatus='prospect', schedule, agency='fmg',clientType='',postTrialMonthlyFee=null,trialEnabled=false}={}) => {
    const name = `Monthly fixture ${crypto.randomUUID().slice(0,8)}`;
    const paymentSchedule=schedule??`${day}${day===1?'st':'th'} of every month`;
    const inserted = await db.prepare("INSERT INTO clients(name,company_name,owner_name,phone,agency_key,lifecycle_status,payment_schedule,monthly_fee,start_date) VALUES(?,?,'','',?,?,?,?,?)")
      .bind(name,name,agency,profile?directoryStatus:status,paymentSchedule,directoryFee,start).run();
    const id = Number(inserted.meta.last_row_id);
    if(profile) await db.prepare('INSERT INTO client_ledger_profiles(client_id,agency_key,status,payment_schedule,monthly_fee_cents,start_date) VALUES(?,?,?,?,?,?)')
      .bind(id,agency,status,paymentSchedule,Math.round(fee*100),start).run();
    await db.prepare("UPDATE clients SET client_type=?,post_trial_monthly_fee=?,trial_enabled=?,trial_revision=?,trial_enabled_at=? WHERE id=?")
      .bind(clientType,postTrialMonthlyFee,trialEnabled?1:0,trialEnabled?1:0,trialEnabled?'2027-01-15T12:00:00.000Z':'',id).run();
    return id;
  };
  const invoice = async (id,{date='2026-12-25',description='Monthly Fees - January 2027',project='',type='invoice',categoryId=af.id,total=40000,status='Draft'}={}) => {
    const inserted = await db.prepare(`INSERT INTO documents(type,company_key,generated_code,client_id,category_id,date,project,status,items_json,subtotal,total,pdf_key) VALUES(?,'fmg',?,?,?,?,?,?,?,?,?,'')`)
      .bind(type,`Legacy-${crypto.randomUUID()}`,id,categoryId,date,project,status,JSON.stringify([{description,qty:1,unitPrice:total}]),total,total).run();
    return Number(inserted.meta.last_row_id);
  };
  return {app,db,af,client,invoice,rows,count};
}

test('billing cycles handle prepayment, year rollover, short months and exact start cutoff',async()=>{
  const {app} = await fixture();
  assert.deepEqual(app.monthlyFeeCycle('2027-01',25),{serviceMonth:'2027-01',dueDate:'2026-12-25'});
  assert.deepEqual(app.monthlyFeeCycle('2027-02',31),{serviceMonth:'2027-02',dueDate:'2027-02-28'});
  assert.deepEqual(app.monthlyFeeCycle('2028-02',30),{serviceMonth:'2028-02',dueDate:'2028-02-29'});
  assert.deepEqual(app.dueMonthlyFeeCycles(25,'2026-01-01','2026-12-24'),[]);
  assert.deepEqual(app.dueMonthlyFeeCycles(25,'2026-01-01','2026-12-25'),[{serviceMonth:'2027-01',dueDate:'2026-12-25'}]);
  assert.deepEqual(app.dueMonthlyFeeCycles(1,'2026-12-24','2026-12-31'),[]);
  assert.deepEqual(app.nextMonthlyFeeCycle(25,'2026-12-26'),{serviceMonth:'2027-02',dueDate:'2027-01-25'});
  assert.equal(app.cairoDate(new Date('2026-12-23T22:30:00Z')),'2026-12-24','Billing uses Cairo midnight, not the host date');
  assert.throws(()=>app.monthlyFeeCycle('2027-13',25));
  assert.throws(()=>app.dueMonthlyFeeCycles(25,'2026-02-30','2026-12-25'));
  for(const [text,day] of [['1st of every month',1],['5th of every month',5],['10th of every month',10],['15th of every month',15],['25th of every month',25],['يوم ٢٥ من كل شهر',25],['۲۵',25]]) assert.equal(app.parseClientPaymentDay(text),day,text);
  for(const text of ['', 'Shoot','Branding','Magazine','2026-12-25','25 / 5','25-30','32','0']) assert.equal(app.parseClientPaymentDay(text),null,text);
});

test('15-client enrollment creates six January drafts on December 25 exactly once without posting a debit',async()=>{
  const f = await fixture();
  const fees = [[25,40000],[25,40000],[25,50000],[25,40000],[25,40000],[25,45000],[1,60000],[1,50000],[1,60000],[5,40000],[10,40000],[10,30000],[10,50000],[15,40000],[15,40000]];
  const ids=[];for(const [day,fee] of fees)ids.push(await f.client({day,fee}));
  for(const id of ids) await f.db.prepare("INSERT INTO client_monthly_retainers(client_id,year,month,amount,status) VALUES(?,2027,1,1,'confirmed')").bind(id).run();
  const before=await f.app.runMonthlyFeeInvoices('2026-12-24');
  assert.deepEqual(before,{date:'2026-12-24',created:0,existing:0,errors:0});
  assert.equal(await f.count('monthly_fee_schedules'),15);
  assert.equal(await f.count('documents'),0,'Enrollment must not backfill December 1–15');
  const concurrent=await Promise.all(Array.from({length:3},()=>f.app.runMonthlyFeeInvoices('2026-12-25')));
  assert.equal(concurrent.reduce((sum,result)=>sum+result.created,0),6);
  assert.equal(concurrent.reduce((sum,result)=>sum+result.errors,0),0);
  const bills=await f.rows('SELECT * FROM documents ORDER BY id');
  assert.equal(bills.length,6);
  assert.equal(bills.reduce((sum,bill)=>sum+bill.total,0),255000,'The finance fee overrides directory and planning values');
  assert.equal(new Set(bills.map(b=>b.generated_code)).size,6);
  assert.equal(Number((await f.db.prepare('SELECT counter FROM categories WHERE id=?').bind(f.af.id).first()).counter),Number(f.af.counter)+6,'Concurrent retries reserve no extra serials');
  assert.equal(globalThis.monthlyFeeNotices.length,0,'Monthly notifications are delivered from durable cycles by the scheduled outbox, never by the non-retryable document callback');
  for(const bill of bills){
    assert.equal(bill.date,'2026-12-25');assert.equal(bill.status,'Draft');assert.equal(bill.currency,'EGP');
    assert.equal(bill.category_id,f.af.id);assert.equal(bill.project,'Monthly Fees - January 2027');
    assert.equal(JSON.parse(bill.items_json)[0].description,'Monthly Fees - January 2027');
    assert.match(bill.payment_terms,/advance payment for January 2027/);
  }
  const repeat=await f.app.runMonthlyFeeInvoices('2026-12-25');
  assert.deepEqual(repeat,{date:'2026-12-25',created:0,existing:0,errors:0});
  const ledger=await f.app.getClientLedgerState({year:2026,month:null,currency:'EGP',clientId:ids[0]});
  assert.equal(ledger.totals.debitCents,0);assert.equal(ledger.totals.balanceCents,0);
  const summary=await f.app.monthlyFeeSummary(ledger.accounts,'2026-12-25');
  assert.equal(summary.nextDueDate,'2027-01-01','The next-run card skips already-completed December25 cycles');
  assert.equal(summary.nextDueCount,3);assert.equal(summary.nextDueTotalCents,17000000);
  assert.equal(summary.eligibleClients,15);assert.equal(summary.monthlyTotalCents,66500000);
  assert.equal(await f.count('client_financial_transactions'),0);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-01')).created,3);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-05')).created,1);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-15')).created,5,'A delayed run catches up enrolled due dates only');
  assert.equal(await f.count('documents'),15);
});

test('only active monthly positive-fee clients qualify, with profile zero and blank respected',async()=>{
  const f=await fixture();
  const accepted=await f.client({fee:12345.67,directoryFee:1,directoryStatus:'prospect'});
  const fallback=await f.client({profile:false,directoryFee:2222.22,status:'active'});
  await f.client({status:'inactive',fee:70000});await f.client({status:'hold'});
  await f.client({status:'shoot'});await f.client({status:'prospect'});
  await f.client({fee:0,directoryFee:90000});await f.client({schedule:'',fee:40000});
  await f.client({start:'2027-02-30'});
  for(const schedule of ['Shoot','Branding','Magazine','25 / 5','2026-12-25'])await f.client({schedule});
  await f.client({agency:'unsupported'});
  assert.equal((await f.app.runMonthlyFeeInvoices('2026-12-25')).created,2);
  const bills=await f.rows('SELECT client_id,total FROM documents ORDER BY client_id');
  assert.deepEqual(bills,[{client_id:accepted,total:12345.67},{client_id:fallback,total:2222.22}]);
  const ledger=await f.app.getClientLedgerState({year:2026,month:null,currency:'EGP',clientId:null});
  const summary=await f.app.monthlyFeeSummary(ledger.accounts,'2026-12-25');
  assert.equal(summary.eligibleClients,2,'An invalid future start is excluded without breaking the finance screen');
  assert.equal(summary.nextDueDate,'2027-01-25');
});

test('legacy service descriptions win over invoice dates and prevent duplicate manual monthly invoices',async()=>{
  const f=await fixture();
  const cycle={serviceMonth:'2027-01',dueDate:'2026-12-25'};
  const match=(date,description,project='')=>f.app.legacyMonthlyInvoiceMatches({date,project,items_json:JSON.stringify([{description}])},cycle,25);
  assert.equal(match('2026-12-25','Monthly Fees - January'),true,'December invoice can bill next January without explicit year');
  assert.equal(match('2026-12-25','Monthly Fees - January 2027'),true);
  assert.equal(match('2026-12-25','Monthly Fees - 2027/01'),true);
  assert.equal(match('2026-12-25','رسوم شهر يناير 2027'),true);
  assert.equal(match('2026-12-25','Monthly Fees - December 2026'),false,'Explicit old service month must not claim January');
  assert.equal(f.app.legacyMonthlyInvoiceMatches({date:'2026-11-25',items_json:JSON.stringify([{description:'Agency Fees - December'}])},{serviceMonth:'2026-12',dueDate:'2026-11-25'},25),true);
  const one=await f.client(),two=await f.client(),three=await f.client();
  const existing=await f.invoice(one,{date:'2026-12-24',description:'Monthly Fees - January 2027',total:39000});
  await f.invoice(two,{date:'2026-11-25',description:'Monthly Fees - December'});
  await f.invoice(three,{type:'quotation'});
  const result=await f.app.runMonthlyFeeInvoices('2026-12-25');
  assert.deepEqual(result,{date:'2026-12-25',created:2,existing:1,errors:0});
  const claimed=await f.db.prepare('SELECT * FROM monthly_fee_invoice_cycles WHERE client_id=?').bind(one).first();
  assert.equal(claimed.document_id,existing);assert.equal(claimed.outcome,'existing');
  assert.equal((await f.db.prepare('SELECT total FROM documents WHERE id=?').bind(existing).first()).total,39000,'Adoption never rewrites manual totals');
  assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM documents WHERE client_id=? AND type='invoice'").bind(two).first()).n,2,'Last service month does not suppress the next one');
  assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM documents WHERE client_id=? AND type='invoice'").bind(three).first()).n,1,'A quotation is not an invoice');
});

test('a deleted generated invoice leaves a durable cycle and is never automatically recreated',async()=>{
  const f=await fixture();const id=await f.client();
  assert.equal((await f.app.runMonthlyFeeInvoices('2026-12-25')).created,1);
  const original=await f.db.prepare('SELECT * FROM documents').first();
  const cycle=await f.db.prepare('SELECT * FROM monthly_fee_invoice_cycles').first();
  await f.db.prepare('DELETE FROM documents WHERE id=?').bind(original.id).run();
  assert.equal((await f.app.runMonthlyFeeInvoices('2026-12-26')).created,0);
  assert.equal(await f.count('documents'),0);assert.equal(await f.count('monthly_fee_invoice_cycles'),1);
  assert.deepEqual(await f.db.prepare('SELECT * FROM monthly_fee_invoice_cycles').first(),cycle);
  const ledger=await f.app.getClientLedgerState({year:2026,month:null,currency:'EGP',clientId:id});
  const summary=await f.app.monthlyFeeSummary(ledger.accounts,'2026-12-25');
  assert.equal(summary.nextDueDate,'2027-01-25','Deleted but completed cycles stay skipped in the next-run summary');
  assert.equal(summary.recent[0].available,0);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-25')).created,1,'The next service month remains billable');
  const next=await f.db.prepare('SELECT * FROM documents WHERE client_id=?').bind(id).first();
  assert.equal(next.project,'Monthly Fees - February 2027');assert.notEqual(next.generated_code,original.generated_code);
});

test('new prices apply prospectively, while generated totals and billing periods remain immutable',async()=>{
  const f=await fixture();const id=await f.client({fee:40000});
  await f.app.runMonthlyFeeInvoices('2026-12-25');
  await f.db.prepare('UPDATE client_ledger_profiles SET monthly_fee_cents=4500000 WHERE client_id=?').bind(id).run();
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-26')).created,0,'A changed schedule enrolled after its due date must not backfill');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-25')).created,1);
  assert.deepEqual(await f.rows('SELECT project,total FROM documents ORDER BY id'),[
    {project:'Monthly Fees - January 2027',total:40000},{project:'Monthly Fees - March 2027',total:45000},
  ]);
});

test('future starts, first enrollment and reactivation do not create historical catch-up bills',async()=>{
  const f=await fixture();
  const future=await f.client({day:25,start:'2027-02-01'});
  const active=await f.client({day:1});
  await f.app.runMonthlyFeeInvoices('2026-12-24');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-01')).created,1);
  await f.db.prepare("UPDATE client_ledger_profiles SET status='inactive' WHERE client_id=?").bind(active).run();
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-01')).created,0);
  await f.db.prepare("UPDATE client_ledger_profiles SET status='active' WHERE client_id=?").bind(active).run();
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-15')).created,0,'Reactivation must not bill missed February1');
  const late=await f.client({day:5,start:'2025-01-01'});
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-16')).created,0,'Old client start dates do not trigger pre-enrollment backfills');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-25')).created,1);
  assert.equal((await f.db.prepare('SELECT date FROM documents WHERE client_id=?').bind(future).first()).date,'2027-02-25');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-03-05')).created,2);
  assert.deepEqual((await f.db.prepare('SELECT date FROM documents WHERE client_id=? ORDER BY date').bind(active).all()).results.map(r=>r.date),['2027-01-01','2027-03-01']);
  assert.equal((await f.db.prepare('SELECT date FROM documents WHERE client_id=?').bind(late).first()).date,'2027-03-05');
});

test('day31 bills once on the final February day and returns to day31 in March',async()=>{
  const f=await fixture();await f.client({day:31,fee:800});
  await f.app.runMonthlyFeeInvoices('2027-02-01');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-27')).created,0);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-28')).created,1);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-03-30')).created,0);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-03-31')).created,1);
  assert.deepEqual((await f.rows('SELECT date FROM documents ORDER BY date')).map(row=>row.date),['2027-02-28','2027-03-31']);
});

test('retainer trial prices follow service months, including day25 prepayments, without changing old invoices or posting debits',async()=>{
  const f=await fixture();
  const id=await f.client({day:25,start:'2027-01-15',fee:1000,clientType:'retainer',postTrialMonthlyFee:1500,trialEnabled:true});
  await f.app.runMonthlyFeeInvoices('2027-01-15');
  for(const day of ['2027-01-25','2027-02-25','2027-03-25'])assert.equal((await f.app.runMonthlyFeeInvoices(day)).created,1);
  const trialInvoices=await f.rows('SELECT * FROM documents ORDER BY id');
  const trialInvoiceBytes=JSON.stringify(trialInvoices);
  const ledger=await f.app.getClientLedgerState({year:2027,month:null,currency:'EGP',clientId:id});
  const aprilSummary=await f.app.monthlyFeeSummary(ledger.accounts,'2027-04-20');
  assert.equal(aprilSummary.monthlyTotalCents,100000,'April is still the original fee');
  assert.equal(aprilSummary.nextDueDate,'2027-04-25');assert.equal(aprilSummary.nextDueTotalCents,150000,'The May service month is paid in advance on April25');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-04-25')).created,1);
  assert.equal(JSON.stringify((await f.rows('SELECT * FROM documents ORDER BY id')).slice(0,trialInvoices.length)),trialInvoiceBytes,'The first new-rate invoice must not alter any old invoice field or serialized line items');
  assert.deepEqual(await f.rows('SELECT project,total FROM documents ORDER BY date'),[
    {project:'Monthly Fees - February 2027',total:1000},{project:'Monthly Fees - March 2027',total:1000},
    {project:'Monthly Fees - April 2027',total:1000},{project:'Monthly Fees - May 2027',total:1500},
  ]);
  const before=await f.rows('SELECT * FROM documents ORDER BY id');
  assert.equal(JSON.parse(before.at(-1).items_json)[0].unitPrice,1500);
  const afterTransitionBytes=JSON.stringify(before);
  for(const day of ['2027-04-25','2027-04-26','2027-05-01']) {
    assert.deepEqual(await f.app.runMonthlyFeeInvoices(day),{date:day,created:0,existing:0,errors:0});
    assert.equal(JSON.stringify(await f.rows('SELECT * FROM documents ORDER BY id')),afterTransitionBytes,'Repeated next-month runs preserve every invoice and its original item JSON');
  }
  assert.equal(await f.count('monthly_fee_invoice_cycles'),4);
  assert.equal(Number((await f.db.prepare('SELECT counter FROM categories WHERE id=?').bind(f.af.id).first()).counter),Number(f.af.counter)+4,'Retries must not consume serial numbers');
  await f.db.prepare('UPDATE clients SET post_trial_monthly_fee=2100,trial_revision=trial_revision+1 WHERE id=?').bind(id).run();
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-05-25')).created,1);
  assert.deepEqual((await f.rows('SELECT * FROM documents ORDER BY id')).slice(0,4),before,'Previously generated invoices remain byte-for-byte unchanged');
  assert.equal((await f.db.prepare('SELECT total FROM documents ORDER BY id DESC LIMIT 1').first()).total,2100);
  assert.equal((await f.app.monthlyFeeSummary(ledger.accounts,'2027-05-26')).monthlyTotalCents,210000);
  assert.equal(await f.count('client_financial_transactions'),0,'The admin still chooses Send To before a debit is posted');
  assert.equal((await f.app.getClientLedgerState({year:2027,month:null,currency:'EGP',clientId:id})).totals.debitCents,0);
});

test('normal payment dates keep the trial-ending month at the old price and only the following month uses the new price',async()=>{
  const f=await fixture();
  const id=await f.client({day:5,start:'2027-01-15',fee:1000,clientType:'retainer',postTrialMonthlyFee:1500,trialEnabled:true});
  await f.app.runMonthlyFeeInvoices('2027-01-15');
  for(const day of ['2027-02-05','2027-03-05','2027-04-05'])assert.equal((await f.app.runMonthlyFeeInvoices(day)).created,1);
  const oldInvoices=await f.rows('SELECT * FROM documents ORDER BY id');
  assert.deepEqual(oldInvoices.map(({project,total})=>({project,total})),[
    {project:'Monthly Fees - February 2027',total:1000},
    {project:'Monthly Fees - March 2027',total:1000},
    {project:'Monthly Fees - April 2027',total:1000},
  ]);
  const oldInvoiceBytes=JSON.stringify(oldInvoices);
  for(const day of ['2027-04-15','2027-04-30','2027-05-04'])assert.equal((await f.app.runMonthlyFeeInvoices(day)).created,0,'Trial expiry does not create a second April invoice or charge before the due date');
  assert.deepEqual(await f.app.runMonthlyFeeInvoices('2027-05-05'),{date:'2027-05-05',created:1,existing:0,errors:0});
  const allInvoices=await f.rows('SELECT * FROM documents ORDER BY id');
  assert.equal(JSON.stringify(allInvoices.slice(0,oldInvoices.length)),oldInvoiceBytes,'Original rows and serialized items remain identical after the new price starts');
  assert.equal(allInvoices.at(-1).project,'Monthly Fees - May 2027');
  assert.equal(allInvoices.at(-1).date,'2027-05-05');
  assert.equal(allInvoices.at(-1).total,1500);
  assert.equal(JSON.parse(allInvoices.at(-1).items_json)[0].unitPrice,1500);
  const allInvoiceBytes=JSON.stringify(allInvoices);
  for(const day of ['2027-05-05','2027-05-06']) {
    assert.deepEqual(await f.app.runMonthlyFeeInvoices(day),{date:day,created:0,existing:0,errors:0});
    assert.equal(JSON.stringify(await f.rows('SELECT * FROM documents ORDER BY id')),allInvoiceBytes);
  }
  assert.equal(await f.count('monthly_fee_invoice_cycles'),4);
  assert.equal(Number((await f.db.prepare('SELECT counter FROM categories WHERE id=?').bind(f.af.id).first()).counter),Number(f.af.counter)+4);
  assert.equal(await f.count('client_financial_transactions'),0,'A generated invoice still requires manual Send To');
  assert.equal((await f.app.getClientLedgerState({year:2027,month:null,currency:'EGP',clientId:id})).totals.debitCents,0);
});

test('project clients never generate monthly invoices, while unconfirmed legacy retainers keep their original fee',async()=>{
  const f=await fixture();
  const project=await f.client({day:5,fee:5000,clientType:'project',start:'2027-01-15',trialEnabled:true,postTrialMonthlyFee:9000});
  const legacy=await f.client({day:5,fee:1000,clientType:'retainer',start:'2027-01-15',postTrialMonthlyFee:2000});
  await f.app.runMonthlyFeeInvoices('2027-05-01');
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-05-05')).created,1);
  assert.deepEqual(await f.rows('SELECT client_id,total FROM documents'),[{client_id:legacy,total:1000}]);
  const ledger=await f.app.getClientLedgerState({year:2027,month:null,currency:'EGP',clientId:null});
  const summary=await f.app.monthlyFeeSummary(ledger.accounts,'2027-05-05');assert.equal(summary.eligibleClients,1);assert.equal(summary.monthlyTotalCents,100000);
  assert.equal(await f.db.prepare('SELECT 1 FROM monthly_fee_invoice_cycles WHERE client_id=?').bind(project).first(),null);
});

test('zero-fee trials wait for the first paid service month, and month-end starts cross years correctly',async()=>{
  const f=await fixture();
  await f.client({day:25,start:'2026-10-31',fee:0,clientType:'retainer',postTrialMonthlyFee:1200,trialEnabled:true});
  await f.app.runMonthlyFeeInvoices('2026-12-24');
  assert.equal((await f.app.runMonthlyFeeInvoices('2026-12-25')).created,0,'January service is still the trial price');
  const ledger=await f.app.getClientLedgerState({year:2027,month:null,currency:'EGP',clientId:null});
  const summary=await f.app.monthlyFeeSummary(ledger.accounts,'2026-12-26');
  assert.equal(summary.monthlyTotalCents,0);assert.equal(summary.nextDueDate,'2027-01-25');assert.equal(summary.nextDueTotalCents,120000);
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-01-25')).created,1,'October31 trial ends January31, so February is the first paid month');
  assert.deepEqual(await f.rows('SELECT date,project,total FROM documents'),[{date:'2027-01-25',project:'Monthly Fees - February 2027',total:1200}]);
});

test('upgrading legacy schedule fingerprints preserves enrolled missed dates, without enrolling historical clients retroactively',async()=>{
  const f=await fixture();const id=await f.client({day:5,fee:1000});
  await f.app.runMonthlyFeeInvoices('2027-01-01');
  const row=await f.db.prepare('SELECT fingerprint FROM monthly_fee_schedules WHERE client_id=?').bind(id).first();
  const legacy=JSON.stringify(JSON.parse(row.fingerprint).slice(0,5));
  await f.db.prepare('UPDATE monthly_fee_schedules SET fingerprint=? WHERE client_id=?').bind(legacy,id).run();
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-02-06')).created,2,'The upgrade keeps January1 enrollment and catches both legitimate missing cycles');
  assert.deepEqual((await f.rows('SELECT date FROM documents ORDER BY date')).map(row=>row.date),['2027-01-05','2027-02-05']);
  assert.equal((await f.db.prepare('SELECT start_date FROM monthly_fee_schedules WHERE client_id=?').bind(id).first()).start_date,'2027-01-01');
});

test('a concurrent trial fee edit fails the snapshot guard before reserving a serial or creating an invoice',async()=>{
  const f=await fixture();const id=await f.client({day:25,fee:1000,start:'2027-01-15',clientType:'retainer',postTrialMonthlyFee:1500,trialEnabled:true});
  await f.app.runMonthlyFeeInvoices('2027-04-20');
  const originalBatch=f.db.batch;let changed=false;
  f.db.batch=async statements=>{
    if(!changed&&statements[0]?.asInput().sql.startsWith('INSERT INTO monthly_fee_guard')){
      changed=true;await f.db.prepare('UPDATE clients SET post_trial_monthly_fee=1800,trial_revision=trial_revision+1 WHERE id=?').bind(id).run();
    }
    return originalBatch.call(f.db,statements);
  };
  try{const result=await f.app.runMonthlyFeeInvoices('2027-04-25');assert.equal(result.created,0);assert.equal(result.errors,1);}
  finally{f.db.batch=originalBatch;}
  assert.ok(changed);assert.equal(await f.count('documents'),0);assert.equal(await f.count('monthly_fee_invoice_cycles'),0);
  assert.equal(Number((await f.db.prepare('SELECT counter FROM categories WHERE id=?').bind(f.af.id).first()).counter),Number(f.af.counter));
  assert.equal((await f.app.runMonthlyFeeInvoices('2027-04-25')).created,1);
  assert.equal((await f.db.prepare('SELECT total FROM documents').first()).total,1800);
});

test('monthly fees cron rejects missing or invalid authorization and reports billing failures',async()=>{
  await build({stdin:{contents:"export {GET} from './app/api/cron/monthly-fees/route';",resolveDir:process.cwd()},outfile:'work/monthly-fee-cron-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-cron-jobs',setup(b){
    b.onResolve({filter:/lib\/monthly-fee-scheduler$/},()=>({path:'monthly',namespace:'fixture'}));
    b.onResolve({filter:/lib\/client-trial-notices$/},()=>({path:'trials',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='monthly'?"export async function runScheduledMonthlyFees(){globalThis.fixtureCronCalls.push('monthly');return {created:1,existing:0,errors:globalThis.fixtureCronErrors}}":"export async function runClientTrialNotices(){return {created:0,pushed:0,pending:0,errors:0,pushErrors:0,skipped:0,exhausted:0}}"}));
  }}]});
  const cron=await import('../work/monthly-fee-cron-test.mjs');
  const originalSecret=process.env.CRON_SECRET;
  globalThis.fixtureCronCalls=[];globalThis.fixtureCronErrors=0;
  const get=authorization=>cron.GET(new Request('https://fixture.test/api/cron/monthly-fees',{headers:authorization?{authorization}:{}}));
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await get()).status,401);
    process.env.CRON_SECRET='isolated-test-value';
    assert.equal((await get()).status,401);
    assert.equal((await get('Bearer wrong')).status,401);
    assert.deepEqual(globalThis.fixtureCronCalls,[],'Unauthorized requests cannot create invoices');
    const success=await get('Bearer isolated-test-value');
    assert.equal(success.status,200);assert.equal(success.headers.get('cache-control'),'no-store');
    assert.deepEqual(await success.json(),{monthlyInvoices:{created:1,existing:0,errors:0},clientTrials:{created:0,pushed:0,pending:0,errors:0,pushErrors:0,skipped:0,exhausted:0}});
    assert.deepEqual(globalThis.fixtureCronCalls,['monthly']);
    globalThis.fixtureCronErrors=1;
    assert.equal((await get('Bearer isolated-test-value')).status,500,'Partial billing failures must be visible to monitoring');
  } finally {
    if(originalSecret===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=originalSecret;
  }
});
