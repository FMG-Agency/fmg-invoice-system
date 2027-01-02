import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work',{recursive:true});
await build({
  stdin:{contents:"export {ClientLedgerPanel} from './app/components/ClientLedgerPanel'; export {CrewLedgerPanel} from './app/components/CrewLedgerPanel'; export {TreasuryPanel,TransferHistory} from './app/components/TreasuryPanel';",resolveDir:process.cwd()},
  outfile:'work/finance-multiselect-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic',
  plugins:[{name:'finance-filter-fixture',setup(builder){
    builder.onLoad({filter:/TreasuryPanel\.tsx$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport {TransferHistory};',loader:'tsx'}));
    builder.onResolve({filter:/^react$|\.module\.css$|^\.\/(MultiSelectFilter|FinanceExportButton|LedgerTreasuryEditor|WorkspacePane)$/},({path})=>({path,namespace:'fixture'}));
    builder.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path.endsWith('.css')?'export default {};':path==='react'?`
      export const Fragment=Symbol.for('react.fragment');
      export const useState=initial=>globalThis.financeMultiHooks.useState(initial);
      export const useMemo=callback=>callback(); export const useCallback=callback=>callback;
      export const useRef=initial=>({current:initial}); export const useId=()=> 'fixture-id'; export const useEffect=()=>{};
    `:path==='./WorkspacePane'?'export const useWorkspaceActive=()=>true;':`export function ${path.slice(2)}(){return null;}`}));
  }}],
});
const {ClientLedgerPanel,CrewLedgerPanel,TreasuryPanel,TransferHistory}=await import('../work/finance-multiselect-test.mjs');
function nodes(node){if(Array.isArray(node))return node.flatMap(nodes);if(!node?.props)return [];return [node,...nodes(node.props.children)];}
function harness(Component,props,initial={}){
 const slots=[],queue=[];let cursor=0;
 const hooks={useState(value){const index=cursor++;if(!(index in slots))slots[index]=index in initial?structuredClone(initial[index]):typeof value==='function'?value():value;return [slots[index],next=>queue.push(()=>{slots[index]=typeof next==='function'?next(slots[index]):next;})];}};
 const render=()=>{while(queue.length)queue.shift()();cursor=0;globalThis.financeMultiHooks=hooks;return Component(props);};
 const all=()=>nodes(render());
 const filter=label=>{const field=all().find(node=>node.type?.name==='MultiSelectFilter'&&node.props.ariaLabel===label);assert.ok(field,`Filter ${label} exists`);return field;};
 const choose=(label,values)=>{filter(label).props.onChange(values);render();};
 const report=(label)=>{const button=all().find(node=>node.type?.name==='FinanceExportButton'&&(label===undefined||node.props.label===label));assert.ok(button,'Export button exists');return button.props.getReport();};
 const native=label=>all().find(node=>node.type==='select'&&node.props['aria-label']===label);
 return {all,filter,choose,report,native,slots};
}
const summary=(report,label)=>report.summary.find(row=>row.label===label)?.value;
const account=(clientId,status)=>({clientId,status,name:`Client ${clientId}`,agencyKey:'fmg',activity:'Brand',monthlyFeeCents:10000,paymentSchedule:'25',openingCents:10000,debitCents:clientId*10000,creditCents:clientId*5000,balanceCents:10000+clientId*5000,annualPlanCents:0,selectedPlanCents:0,startDate:'',contractStatus:'',relationshipStage:'',notes:'',profileVersion:1});
const accounts=[account(1,'active'),account(2,'hold'),account(3,'inactive')];
const ledgerEntry=(id,source,category,debitCents,creditCents)=>({id,key:String(id),date:'2027-01-02',source,sourceLabel:source,category,description:`Movement ${id}`,debitCents,creditCents,balanceCents:40000,clientId:1,currency:'EGP',reference:'',paymentMethod:'',author:'Fixture',isOpening:false,editable:false});
const ledgerState={year:2027,month:null,currency:'EGP',currencies:['EGP','USD'],accounts,entries:[ledgerEntry(1,'invoice','Plan',20000,0),ledgerEntry(2,'transaction','Payment',0,10000),ledgerEntry(3,'history','Plan',30000,0),ledgerEntry(4,'transaction','Refund',0,-5000)],invoices:[],plans:[],totals:{openingCents:30000,debitCents:60000,creditCents:30000,balanceCents:60000,dueCents:60000,advanceCents:0},importInfo:null};
function ledger(detail=false){return harness(ClientLedgerPanel,{initialTab:'accounts',showToast(){}},{0:2027,3:detail?1:null,4:ledgerState,5:`year=2027&currency=EGP${detail?'&clientId=1':''}:0`});}

test('client accounts: multiple statuses OR together, active remains the default, exports do not duplicate accounts',()=>{
 const ui=ledger();assert.deepEqual(ui.filter('حالة العميل').props.value,['active']);assert.deepEqual(ui.report().rows.map(row=>row.name),['Client 1']);
 ui.choose('حالة العميل',['active','hold','active']);const report=ui.report();assert.deepEqual(report.rows.map(row=>row.name),['Client 1','Client 2']);assert.equal(summary(report,'Debit (Shown Accounts)'),300);assert.equal(summary(report,'Balance (Shown Accounts)'),350);
 ui.choose('حالة العميل',[]);assert.equal(ui.report().rows.length,3);
 assert.ok(ui.native('عملة الحسابات'));assert.ok(ui.native('شهر الحسابات'));assert.ok(ui.native('ترتيب حسابات العملاء'));
});
test('client statement: sources OR and categories OR intersect; signed totals and full-period balances remain exact',()=>{
 const ui=ledger(true);ui.choose('مصدر حركة الحساب',['invoice','transaction']);ui.choose('تصنيف حركة الحساب',['Plan','Refund']);
 const report=ui.report('تصدير الكشف');assert.deepEqual(report.rows.map(row=>row.description),['Movement 1','Movement 4']);assert.equal(summary(report,'Debit (Shown Transactions)'),200);assert.equal(summary(report,'Credit (Shown Transactions)'),-50);assert.equal(summary(report,'Net (Shown Transactions)'),250);assert.equal(summary(report,'Closing Balance (Full Period)'),150);
 assert.match(report.subtitle,/Plan، Refund/);ui.choose('مصدر حركة الحساب',[]);assert.equal(ui.report('تصدير الكشف').rows.length,3);ui.choose('تصنيف حركة الحساب',[]);assert.equal(ui.report('تصدير الكشف').rows.length,4);
});

const treasuryEntry=(id,kind,categoryId,subcategoryId,methodId,amountCents)=>({id,date:'2027-01-02',kind,categoryId,subcategoryId,methodId,amountCents,description:`Treasury ${id}`,categoryName:categoryId===1?'Clients':'Costs',subcategoryName:`Sub ${subcategoryId}`,methodName:methodId===1?'InstaPay':'Cash',party:'',reference:'',author:'Fixture',balanceCents:120000});
const transfer=(id,cancelledAt,amountCents)=>({id,date:'2027-01-02',createdAt:'2027-01-02T12:00:00Z',fromMethodName:'InstaPay',toMethodName:'Cash',note:'',reference:'',author:'Fixture',cancellationReason:'',cancelledBy:'',cancelledAt,amountCents});
const treasuryState={month:'2027-01',version:1,openingSet:true,openingCents:100000,incomeCents:25000,expenseCents:8000,closingCents:117000,balances:[],clients:[],orders:[],methods:[{id:1,name:'InstaPay'},{id:2,name:'Cash'}],categories:[{id:1,kind:'income',name:'Clients'},{id:2,kind:'expense',name:'Costs'}],subcategories:[{id:11,categoryId:1,name:'Retainers'},{id:12,categoryId:1,name:'Projects'},{id:21,categoryId:2,name:'Rent'}],entries:[treasuryEntry('a','income',1,11,1,30000),treasuryEntry('b','income',1,12,2,-5000),treasuryEntry('c','expense',2,21,1,10000),treasuryEntry('d','expense',2,21,2,-2000)],transfers:[transfer('t1',null,5000),transfer('t2','2027-01-03T12:00:00Z',9000)]};
const treasury=()=>harness(TreasuryPanel,{showToast(){}},{0:'2027-01',1:treasuryState,2:'2027-01:0'});
test('treasury: combined movement/category/method selections export each signed movement once',()=>{
 const ui=treasury();ui.choose('نوع الحركة',['income','expense']);ui.choose('فلترة التصنيف الرئيسي',['1','2']);ui.choose('طريقة الدفع',['1','1']);
 const report=ui.report('تصدير الظاهر');assert.deepEqual(report.rows.filter(row=>row.number).map(row=>row.description),['Treasury a','Treasury c']);assert.equal(summary(report,'إيرادات الحركات الظاهرة'),300);assert.equal(summary(report,'مصروفات الحركات الظاهرة'),100);assert.equal(summary(report,'رصيد آخر الشهر كاملًا'),1170);
 ui.choose('طريقة الدفع',['1','2']);const both=ui.report('تصدير الظاهر');assert.equal(both.rows.filter(row=>row.number).length,4);assert.equal(summary(both,'إيرادات الحركات الظاهرة'),250);assert.equal(summary(both,'مصروفات الحركات الظاهرة'),80);assert.equal(summary(both,'صافي الحركات الظاهرة'),170);assert.match(both.subtitle,/InstaPay، Cash/);
});
test('treasury: main and subcategory dependencies reset without resetting payment choices',()=>{
 const ui=treasury();ui.choose('طريقة الدفع',['2']);ui.choose('فلترة التصنيف الرئيسي',['1','2']);ui.choose('فلترة التصنيف الفرعي',['11','21']);
 assert.deepEqual(ui.filter('فلترة التصنيف الفرعي').props.options.map(option=>option.value),['11','12','21']);ui.choose('نوع الحركة',['expense']);
 assert.deepEqual(ui.filter('فلترة التصنيف الرئيسي').props.value,[]);assert.deepEqual(ui.filter('فلترة التصنيف الفرعي').props.value,[]);assert.deepEqual(ui.filter('فلترة التصنيف الفرعي').props.options.map(option=>option.value),['21']);assert.deepEqual(ui.filter('طريقة الدفع').props.value,['2']);
 ui.choose('نوع الحركة',[]);ui.choose('طريقة الدفع',[]);assert.equal(ui.report('تصدير الظاهر').rows.filter(row=>row.number).length,4);
});
test('transfer history: active and cancelled OR together without counting cancelled money',()=>{
 const ui=harness(TransferHistory,{state:treasuryState,transfers:treasuryState.transfers,month:'2027-01',busy:false,showToast(){},onCancel(){},onEdit(){},onDelete(){}});
 ui.choose('حالة التحويل',['active','cancelled','active']);const report=ui.report('تصدير التحويلات');assert.equal(report.rows.length,2);assert.equal(summary(report,'التحويلات المسجلة الظاهرة'),1);assert.equal(summary(report,'مجموع مبالغ التحويلات المسجلة'),50);assert.equal(summary(report,'أثر التحويلات على إجمالي الخزنة'),0);
});

const crewAccount=(crewId,category,active)=>({crewId,category,active,name:`Talent ${crewId}`,modelGroup:'',archived:false,openingCents:0,debitCents:crewId*10000,creditCents:crewId*20000,balanceCents:-crewId*10000,workOrderCount:3,unpricedCount:1});
const crewAccounts=[crewAccount(1,'photographer',true),crewAccount(2,'model',false),crewAccount(3,'videographer',true)];
const crewEntry=(id,source,debitCents,creditCents)=>({key:String(id),id,crewId:1,date:'2027-01-02',category:'Fee',description:`Talent movement ${id}`,reference:'',paymentMethod:'',debitCents,creditCents,balanceCents:-10000,isOpening:false,source,editable:false,version:1,kind:'charge',side:'credit',amountCents:creditCents,assignmentKey:null,orderId:null,orderCode:'',sourceActive:true});
const assignment=(key,sourceActive,feeCents)=>({key,orderId:1,orderCode:`WO-${key}`,workDate:'2027-01-02',clientName:'Client',resourceName:'Talent 1',category:'photographer',crewId:1,feeCents,description:'',sourceActive});
const crewState={year:2027,month:null,crewId:null,accounts:crewAccounts,people:crewAccounts,selected:null,entries:[crewEntry(1,'work_order',0,20000),crewEntry(2,'manual',10000,0)],assignments:[assignment('a',true,null),assignment('b',false,5000),assignment('c',true,20000)],canManage:false};
function crew(detail=false,orders=false){return harness(CrewLedgerPanel,{showToast(){},initialCrewId:detail?1:null},{0:2027,2:detail?1:null,3:{...crewState,selected:detail?crewAccounts[0]:null},4:`year=2027${detail?'&crewId=1':''}:0`,13:orders?'orders':'statement'});}
test('talent accounts: category OR intersects active/inactive and exported totals follow visible accounts',()=>{
 const ui=crew();assert.deepEqual(ui.filter('Talent status').props.value,['active']);ui.choose('Filter talent category',['photographer','model']);assert.deepEqual(ui.report('Export shown').rows.map(row=>row.name),['Talent 1']);
 ui.choose('Talent status',['active','inactive']);const report=ui.report('Export shown');assert.deepEqual(report.rows.map(row=>row.name),['Talent 1','Talent 2']);assert.equal(summary(report,'Fees · shown accounts'),600);assert.equal(summary(report,'Closing · shown accounts'),-300);ui.choose('Filter talent category',[]);assert.equal(ui.report('Export shown').rows.length,3);assert.ok(ui.native('Account month'));assert.ok(ui.native('Sort talent accounts'));
});
test('talent statement: multiple sources do not duplicate fees and preserve the full account balance',()=>{
 const ui=crew(true);ui.choose('Statement source',['work_order','manual','work_order']);const report=ui.report('Export shown');assert.equal(report.rows.length,2);assert.equal(summary(report,'Paid · shown movements'),100);assert.equal(summary(report,'Fees · shown movements'),200);assert.equal(summary(report,'Closing · full period'),-100);ui.choose('Statement source',['manual']);assert.equal(ui.report('Export shown').rows.length,1);
});
test('talent work order fees: pending and removed resources combine without counting removed fees',()=>{
 const ui=crew(true,true);ui.choose('Work order fee status',['pending','removed']);const report=ui.report('Export shown');assert.deepEqual(report.rows.map(row=>row.order),['WO-a','WO-b']);assert.equal(summary(report,'Confirmed active fees shown'),0);ui.choose('Work order fee status',[]);assert.equal(ui.report('Export shown').rows.length,3);
});
