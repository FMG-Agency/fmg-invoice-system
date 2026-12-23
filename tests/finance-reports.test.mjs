import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
await mkdir('work/finance-reports-test',{recursive:true});
await build({entryPoints:['app/lib/finance-reports.ts'],outfile:'work/finance-reports-test/reports.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
const {clientAccountsReport,clientStatementReport,clientPlansReport,clientInvoicesReport,treasuryReport}=await import('../work/finance-reports-test/reports.mjs');
const account={clientId:9,name:'عميل تجريبي',status:'active',agencyKey:'fmg',activity:'Test',paymentSchedule:'Monthly',monthlyFeeCents:12345,openingCents:50000,debitCents:80000,creditCents:30000,balanceCents:100000,annualPlanCents:10000};
const input={year:2026,currency:'EGP',periodLabel:'December 2026',filterLabel:'بحث: تصوير'};
test('account export preserves current order, filtered totals and numeric currency units',()=>{
 const report=clientAccountsReport([{...account,clientId:10,name:'Second',balanceCents:-10000},account],input);
 assert.deepEqual(report.rows.map(row=>row.name),['Second','عميل تجريبي']);
 assert.equal(report.rows[1].fee,123.45);
 assert.equal(report.summary.find(row=>row.label==='رصيد الحسابات الظاهرة').value,900);
 assert.match(report.subtitle,/بحث: تصوير/);
});
test('filtered statement keeps actual balance and excludes opening rows from visible movement totals',()=>{
 const entry={date:'2026-12-01',category:'تصوير',sourceLabel:'حركة حساب',description:'Payment',reference:'',paymentMethod:'Cash',debitCents:12000,creditCents:0,balanceCents:97000,isOpening:false};
 const report=clientStatementReport(account,[{...entry,isOpening:true,debitCents:50000},entry],input);
 assert.equal(report.rows[0].debit,null);
 assert.equal(report.rows[1].balance,970);
 assert.equal(report.summary.find(row=>row.label==='مدين الحركات الظاهرة').value,120);
 assert.equal(report.summary.find(row=>row.label==='رصيد نهاية الفترة كاملة').value,1000);
});
test('treasury export includes only visible entries, keeps source row number, and distinguishes full-month totals',()=>{
 const first={id:'a',date:'2026-12-02',kind:'income',amountCents:10000,description:'Hidden income',balanceCents:20000};
 const shown={id:'b',date:'2026-12-03',kind:'expense',amountCents:3000,description:'Visible expense',balanceCents:17000};
 const state={month:'2026-12',openingSet:true,openingCents:10000,incomeCents:10000,expenseCents:3000,closingCents:17000,entries:[first,shown],clients:[]};
 const report=treasuryReport(state,[shown],'December 2026','Expenses');
 assert.equal(report.rows.length,3);assert.equal(report.rows[1].number,2);
 assert.ok(!report.rows.some(row=>row.description==='Hidden income'));
 assert.equal(report.summary.find(row=>row.label==='إيرادات الحركات الظاهرة').value,0);
 assert.equal(report.rows.at(-1).income,100);assert.equal(report.rows.at(-1).balance,170);
});
test('plans export marks paused values and does not infer missing months as recorded zero plans',()=>{
 const report=clientPlansReport([account],[{clientId:9,year:2026,month:1,amountCents:10000,status:'confirmed'},{clientId:9,year:2026,month:2,amountCents:90000,status:'paused'}],2026,Array.from({length:12},(_,i)=>String(i+1)));
 assert.equal(report.rows[0].month1,100);assert.match(report.rows[0].month2,/متوقف/);assert.equal(report.rows[0].month3,null);
 assert.equal(report.summary[0].value,100);
});
test('invoice export does not combine currencies or expose lifecycle status as account posting status',()=>{
 const invoices=[{id:1,code:'A',date:'2026-12-01',currency:'EGP',totalCents:10000,paidCents:2000,remainingCents:8000,status:'Sent',excluded:false},{id:2,code:'B',date:'2026-12-01',currency:'USD',totalCents:10000,paidCents:0,remainingCents:10000,status:'Draft',excluded:false}];
 const report=clientInvoicesReport(account,invoices);
 assert.equal(report.summary.length,2);assert.equal(report.summary[0].value,100);assert.equal(report.summary[1].value,100);
 assert.equal(report.currency,'عملات متعددة');assert.equal(clientInvoicesReport(account,[invoices[1]]).currency,'USD');
 assert.equal(report.rows[0].account,'مضافة للحساب');assert.equal(report.rows[1].account,'غير مضافة للحساب');
});
