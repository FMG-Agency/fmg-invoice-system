import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
await mkdir('work/finance-reports-test',{recursive:true});
await build({entryPoints:['app/lib/finance-reports.ts'],outfile:'work/finance-reports-test/reports.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
const {clientAccountsReport,clientStatementReport,clientPlansReport,clientInvoicesReport,treasuryReport,treasuryTransfersReport}=await import('../work/finance-reports-test/reports.mjs');
const account={clientId:9,name:'عميل تجريبي',status:'active',agencyKey:'fmg',activity:'Test',paymentSchedule:'Monthly',monthlyFeeCents:12345,openingCents:50000,debitCents:80000,creditCents:30000,balanceCents:100000,annualPlanCents:10000};
const input={year:2026,currency:'EGP',periodLabel:'December 2026',filterLabel:'بحث: تصوير'};
test('account export preserves current order, filtered totals and numeric currency units',()=>{
 const report=clientAccountsReport([{...account,clientId:10,name:'Second',balanceCents:-10000},account],input);
 assert.deepEqual(report.rows.map(row=>row.name),['Second','عميل تجريبي']);
 assert.equal(report.rows[1].fee,123.45);
 assert.equal(report.summary.find(row=>row.label==='Balance (Shown Accounts)').value,900);
 assert.match(report.subtitle,/بحث: تصوير/);
});
test('filtered statement keeps actual balance and excludes opening rows from visible movement totals',()=>{
 const entry={date:'2026-12-01',category:'تصوير',sourceLabel:'حركة حساب',description:'Payment',reference:'',paymentMethod:'Cash',debitCents:12000,creditCents:0,balanceCents:97000,isOpening:false};
 const report=clientStatementReport(account,[{...entry,isOpening:true,debitCents:50000},entry],input);
 assert.equal(report.rows[0].debit,null);
 assert.equal(report.rows[1].balance,970);
 assert.equal(report.summary.find(row=>row.label==='Debit (Shown Transactions)').value,120);
 assert.equal(report.summary.find(row=>row.label==='Closing Balance (Full Period)').value,1000);
});

test('client statements use English headings and LTR without translating or mutating any row data',()=>{
 const entries=[
  {date:'',category:'مخصص',sourceLabel:'Opening balance',description:'رصيد سابق',reference:'',paymentMethod:'نقدي',debitCents:50000,creditCents:0,balanceCents:50000,isOpening:true},
  {date:'2026-12-02',category:'جلسات تصوير',sourceLabel:'Invoice',description:'تصوير منتجات\nتفاصيل الخدمة',reference:'Brand-MG0034',paymentMethod:'إنستا باي',debitCents:12345,creditCents:0,balanceCents:62345,isOpening:false},
  {date:'2026-12-03',category:'تسوية',sourceLabel:'تسوية',description:'إيراد مرتد',reference:'RET-1',paymentMethod:'نقدي',debitCents:0,creditCents:-2345,balanceCents:64690,isOpening:false},
 ];
 const before=JSON.stringify({account,entries,input});
 const report=clientStatementReport(account,entries,input);
 assert.equal(report.title,'Account Statement · عميل تجريبي');assert.equal(report.direction,'ltr');assert.equal(report.language,'en');
 assert.deepEqual(report.columns.map(column=>column.label),['Date','Category / Source','Description','Reference / Payment Method','Debit','Credit','Running Balance']);
 assert.deepEqual(report.summary.map(item=>item.label),['Opening Balance (Full Period)','Debit (Shown Transactions)','Credit (Shown Transactions)','Net (Shown Transactions)','Closing Balance (Full Period)']);
 assert.match(report.subtitle,/3 transactions shown/);assert.match(report.subtitle,/بحث: تصوير/);
 assert.doesNotMatch(report.footer,/[\u0600-\u06ff]/);
 assert.deepEqual(report.rows,[
  {date:'غير مسجل',category:'رصيد افتتاحي\nOpening balance',description:'رصيد سابق',reference:'نقدي',debit:null,credit:null,balance:500},
  {date:'2026-12-02',category:'جلسات تصوير\nInvoice',description:'تصوير منتجات\nتفاصيل الخدمة',reference:'Brand-MG0034 / إنستا باي',debit:123.45,credit:0,balance:623.45},
  {date:'2026-12-03',category:'تسوية\nتسوية',description:'إيراد مرتد',reference:'RET-1 / نقدي',debit:0,credit:-23.45,balance:646.9},
 ]);
 assert.equal(JSON.stringify({account,entries,input}),before);
 const treasury=treasuryReport({month:'2026-12',openingSet:true,openingCents:0,incomeCents:0,expenseCents:0,closingCents:0,entries:[],clients:[]},[],'ديسمبر 2026','');
 assert.equal(treasury.direction,undefined);assert.equal(treasury.language,undefined);
 assert.ok(treasury.columns.some(column=>/[\u0600-\u06ff]/.test(column.label)),'Unspecified report options keep the existing Arabic Treasury report');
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
 assert.equal(report.sections,undefined,'older cached payloads do not invent a payment-method allocation');
});

test('payment-method balances use the full month even when movements are filtered out',()=>{
 const first={id:'cash',date:'2026-12-02',kind:'income',amountCents:150000,description:'Visible cash income',balanceCents:1200000,methodId:1,methodName:'Cash'};
 const hidden={id:'insta',date:'2026-12-03',kind:'income',amountCents:250000,description:'Hidden InstaPay income',balanceCents:1450000,methodId:2,methodName:'InstaPay'};
 const balances=[
  {methodId:1,methodName:'Cash',openingCents:600000,incomeCents:150000,expenseCents:20000,closingCents:730000},
  {methodId:2,methodName:'InstaPay',openingCents:400000,incomeCents:250000,expenseCents:50000,closingCents:600000},
  {methodId:null,methodName:'غير موزع',openingCents:50000,incomeCents:0,expenseCents:0,closingCents:50000},
 ];
 const state={month:'2026-12',openingSet:true,openingCents:1050000,incomeCents:400000,expenseCents:70000,closingCents:1380000,entries:[first,hidden],clients:[],balances};
 const before=JSON.stringify(state);
 const report=treasuryReport(state,[first],'December 2026','Cash only');
 const section=report.sections[0];
 assert.equal(report.rows.length,3);assert.equal(report.rows[1].description,'Visible cash income');
 assert.equal(report.summary.find(item=>item.label==='إيرادات الحركات الظاهرة').value,1500);
 assert.deepEqual(section.rows.map(row=>row.method),['Cash','InstaPay','غير موزع']);
 assert.deepEqual(section.rows[1],{method:'InstaPay',opening:4000,income:2500,expense:500,closing:6000});
 for(const key of ['opening','income','expense','closing'])assert.equal(section.rows.reduce((sum,row)=>sum+row[key],0),section.totals[key]);
 assert.equal(section.totals.closing,13800);
 assert.match(section.subtitle,/لا تتأثر بالفلاتر/);
 const empty=treasuryReport(state,[],'December 2026','No matches');
 assert.deepEqual(empty.sections,report.sections);
 assert.equal(empty.summary.find(item=>item.label==='إيرادات الحركات الظاهرة').value,0);
 assert.equal(JSON.stringify(state),before);
});
test('plans export marks paused values and does not infer missing months as recorded zero plans',()=>{
 const report=clientPlansReport([account],[{clientId:9,year:2026,month:1,amountCents:10000,status:'confirmed'},{clientId:9,year:2026,month:2,amountCents:90000,status:'paused'}],2026,Array.from({length:12},(_,i)=>String(i+1)));
 assert.equal(report.rows[0].month1,100);assert.match(report.rows[0].month2,/متوقف/);assert.equal(report.rows[0].month3,null);
 assert.equal(report.summary[0].value,100);
});

test('negative income stays in the income column and reduces filtered and full-month totals',()=>{
 const positive={id:'paid',date:'2026-12-02',kind:'income',amountCents:20000,description:'Payment',balanceCents:30000};
 const negative={id:'reversed',date:'2026-12-03',kind:'income',amountCents:-12550,description:'Income reversal',balanceCents:17450};
 const expense={id:'expense',date:'2026-12-04',kind:'expense',amountCents:5000,description:'Expense',balanceCents:12450};
 const state={month:'2026-12',openingSet:true,openingCents:10000,incomeCents:7450,expenseCents:5000,closingCents:12450,entries:[positive,negative,expense],clients:[],balances:[
  {methodId:1,methodName:'InstaPay',openingCents:10000,incomeCents:20000,expenseCents:5000,closingCents:25000},
  {methodId:2,methodName:'نقدي',openingCents:0,incomeCents:-12550,expenseCents:0,closingCents:-12550},
 ]};
 const full=treasuryReport(state,state.entries,'December 2026','');
 assert.equal(full.rows[2].income,-125.5);assert.equal(full.rows[2].expense,null);
 assert.equal(full.rows[2].balance,174.5);
 assert.equal(full.summary.find(row=>row.label==='إيرادات الحركات الظاهرة').value,74.5);
 assert.equal(full.summary.find(row=>row.label==='مصروفات الحركات الظاهرة').value,50);
 assert.equal(full.rows.at(-1).income,74.5);assert.equal(full.rows.at(-1).balance,124.5);
 const filtered=treasuryReport(state,[negative],'December 2026','Income reversal');
 assert.equal(filtered.rows[1].number,2);assert.equal(filtered.rows[1].income,-125.5);
 assert.equal(filtered.summary.find(row=>row.label==='إيرادات الحركات الظاهرة').value,-125.5);
 assert.equal(filtered.summary.find(row=>row.label==='مصروفات الحركات الظاهرة').value,0);
 assert.equal(filtered.rows.at(-1).income,74.5);assert.equal(filtered.rows.at(-1).balance,124.5);
 assert.deepEqual(filtered.sections,full.sections,'Filtering keeps full-month wallet balances');
 assert.equal(filtered.sections[0].rows[1].income,-125.5);assert.equal(filtered.sections[0].rows[1].closing,-125.5);
 assert.equal(filtered.sections[0].totals.income,74.5);
});
test('negative expenses remain expenses and increase the full-month and payment-method closing balance',()=>{
 const paid={id:'paid-expense',date:'2026-12-02',kind:'expense',amountCents:50000,description:'Paid expense',balanceCents:50000};
 const returned={id:'returned-expense',date:'2026-12-03',kind:'expense',amountCents:-75000,description:'Expense returned',balanceCents:125000};
 const state={month:'2026-12',openingSet:true,openingCents:100000,incomeCents:0,expenseCents:-25000,closingCents:125000,entries:[paid,returned],clients:[],balances:[
  {methodId:1,methodName:'نقدي',openingCents:100000,incomeCents:0,expenseCents:-25000,closingCents:125000},
 ]};
 const full=treasuryReport(state,state.entries,'December 2026','');
 assert.equal(full.rows[2].expense,-750);assert.equal(full.rows[2].income,null);assert.equal(full.rows[2].balance,1250);
 assert.equal(full.summary.find(row=>row.label==='مصروفات الحركات الظاهرة').value,-250);
 assert.equal(full.rows.at(-1).expense,-250);assert.equal(full.rows.at(-1).balance,1250);
 const filtered=treasuryReport(state,[returned],'December 2026','Returned expense');
 assert.equal(filtered.summary.find(row=>row.label==='مصروفات الحركات الظاهرة').value,-750);
 assert.equal(filtered.summary.find(row=>row.label==='إيرادات الحركات الظاهرة').value,0);
 assert.deepEqual(filtered.sections,full.sections);assert.equal(full.sections[0].totals.expense,-250);assert.equal(full.sections[0].totals.closing,1250);
});

test('client statement exports treasury settlements as negative credits without changing their balance effect',()=>{
 const payment={date:'2026-12-02',category:'سداد',sourceLabel:'Treasury receipt',description:'Client payment',reference:'',paymentMethod:'نقدي',debitCents:0,creditCents:10000,balanceCents:0,isOpening:false};
 const settlement={...payment,date:'2026-12-03',category:'تسوية',sourceLabel:'تسوية',description:'Income adjustment',creditCents:-2500,balanceCents:2500};
 const adjusted={...account,openingCents:10000,debitCents:0,creditCents:7500,balanceCents:2500};
 const report=clientStatementReport(adjusted,[payment,settlement],input);
 assert.equal(report.rows[1].credit,-25);assert.equal(report.rows[1].debit,0);assert.equal(report.rows[1].balance,25);assert.match(report.rows[1].category,/تسوية/);
 assert.equal(report.summary.find(row=>row.label==='Credit (Shown Transactions)').value,75);assert.equal(report.summary.find(row=>row.label==='Debit (Shown Transactions)').value,0);
 const filtered=clientStatementReport(adjusted,[settlement],input);
 assert.equal(filtered.summary.find(row=>row.label==='Credit (Shown Transactions)').value,-25);assert.equal(filtered.summary.find(row=>row.label==='Closing Balance (Full Period)').value,25);
});

test('invoice export does not combine currencies or expose lifecycle status as account posting status',()=>{
 const invoices=[{id:1,code:'A',date:'2026-12-01',currency:'EGP',totalCents:10000,paidCents:2000,remainingCents:8000,status:'Sent',excluded:false},{id:2,code:'B',date:'2026-12-01',currency:'USD',totalCents:10000,paidCents:0,remainingCents:10000,status:'Draft',excluded:false}];
 const report=clientInvoicesReport(account,invoices);
 assert.equal(report.summary.length,2);assert.equal(report.summary[0].value,100);assert.equal(report.summary[1].value,100);
 assert.equal(report.currency,'عملات متعددة');assert.equal(clientInvoicesReport(account,[invoices[1]]).currency,'USD');
 assert.equal(report.rows[0].account,'مضافة للحساب');assert.equal(report.rows[1].account,'غير مضافة للحساب');
});

test('internal transfer exports reconcile wallet balances without adding cashbook revenue or expenses',()=>{
 const transfers=[
  {id:'one',month:'2026-12',date:'2026-12-05',fromMethodId:2,fromMethodName:'InstaPay',toMethodId:1,toMethodName:'نقدي',amountCents:250000,note:'سحب نقدي',reference:'T-1',author:'Admin',createdAt:'2026-12-05 11:30:00',cancelledAt:null,cancelledBy:'',cancellationReason:''},
  {id:'cancelled',month:'2026-12',date:'2026-12-04',fromMethodId:1,fromMethodName:'نقدي',toMethodId:2,toMethodName:'InstaPay',amountCents:10000,note:'Wrong direction',reference:'',author:'Admin',createdAt:'2026-12-04T10:00:00Z',cancelledAt:'2026-12-05T10:00:00Z',cancelledBy:'Admin',cancellationReason:'اتجاه غير صحيح'},
 ];
 const state={month:'2026-12',openingSet:true,openingCents:1000000,incomeCents:20000,expenseCents:-5000,closingCents:1025000,entries:[],clients:[],transfers,balances:[
  {methodId:1,methodName:'نقدي',openingCents:400000,incomeCents:0,expenseCents:-5000,transferInCents:250000,transferOutCents:0,closingCents:655000},
  {methodId:2,methodName:'InstaPay',openingCents:600000,incomeCents:20000,expenseCents:0,transferInCents:0,transferOutCents:250000,closingCents:370000},
 ]};
 const before=JSON.stringify(state);
 const report=treasuryReport(state,[],'December 2026','No visible income');
 assert.equal(report.rows.length,2,'only opening/closing are ordinary entries');
 assert.equal(report.rows.at(-1).income,200);assert.equal(report.rows.at(-1).expense,-50);assert.equal(report.rows.at(-1).balance,10250);
 assert.equal(report.summary.find(item=>item.label==='إيرادات الحركات الظاهرة').value,0);
 const wallets=report.sections[0];
 for(const row of wallets.rows)assert.equal(row.opening+row.income-row.expense+row.transferIn-row.transferOut,row.closing);
 assert.equal(wallets.totals.transferIn,2500);assert.equal(wallets.totals.transferOut,2500);
 assert.equal(wallets.rows.reduce((sum,row)=>sum+row.closing,0),state.closingCents/100);
 assert.equal(report.sections[1].rows.length,2,'full-month history survives cashbook filters');
 assert.match(report.sections[1].rows[1].status,/ملغي.*اتجاه غير صحيح/);
 assert.ok(report.sections.every(section=>section.columns.length<=report.columns.length));
 const history=treasuryTransfersReport(state,transfers,'December 2026');
 assert.equal(history.rows[0].amount,2500);assert.equal(history.rows[0].from,'InstaPay');assert.equal(history.rows[0].to,'نقدي');
 assert.equal(history.rows[0].createdAt,'05/12/2026, 13:30','SQL UTC timestamps displayed in Cairo');
 assert.equal(history.summary[0].value,1);assert.equal(history.summary[1].value,2500);assert.equal(history.summary[2].value,1);assert.equal(history.summary[3].value,0);
 const filtered=treasuryTransfersReport(state,[transfers[1]],'December 2026');
 assert.equal(filtered.rows.length,1);assert.equal(filtered.summary[1].value,0,'cancelled amounts never counted as active');
 assert.equal(JSON.stringify(state),before,'report mapping is read only');
 const edited={...transfers[0],amountCents:12345,note:'المبلغ بعد التعديل',updatedBy:'Finance editor',updatedAt:'2026-12-06 12:15:00'};
 const editedHistory=treasuryTransfersReport({...state,transfers:[edited]},[edited],'December 2026');
 assert.equal(editedHistory.rows.length,1,'edited transfer replaces the original row');
 assert.equal(editedHistory.rows[0].amount,123.45);assert.equal(editedHistory.summary[1].value,123.45);
 assert.match(editedHistory.rows[0].status,/آخر تعديل.*Finance editor.*06\/12\/2026, 14:15/);
 assert.equal(editedHistory.rows[0].createdAt,history.rows[0].createdAt,'original creation timestamp is preserved');
 const deletedHistory=treasuryTransfersReport({...state,transfers:[]},[],'December 2026');
 assert.equal(deletedHistory.rows.length,0);assert.equal(deletedHistory.summary[1].value,0);
});
