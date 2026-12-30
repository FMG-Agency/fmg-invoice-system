import type { FinanceReport } from './finance-export';
import type { CrewLedgerAccount, CrewLedgerAssignment, CrewLedgerEntry } from './crew-ledger-types';

export const crewCategoryLabel = (category:string) => category === 'model' ? 'Model' : category === 'videographer' ? 'Videographer' : 'Photographer';
export const crewBalanceLabel = (cents:number) => cents < 0 ? 'Due to talent' : cents > 0 ? 'Advance with talent' : 'Settled';
const sum = <T,>(rows:T[], get:(row:T)=>number) => rows.reduce((total,row)=>total+get(row),0)/100;
const footer = 'Debit records payments to talent. Credit records agreed fees. A negative balance is due to talent; a positive balance is an advance. These records are independent of Treasury and Client Accounts.';

export function crewAccountsReport(accounts:CrewLedgerAccount[],period:string):FinanceReport {
  return {title:'Talent & Crew Accounts',subtitle:`${period} · EGP · ${accounts.length} accounts shown`,filename:`FMG-Talent-Accounts-${period}`,currency:'EGP',language:'en',direction:'ltr',landscape:true,
    columns:[{key:'name',label:'Talent / Crew',width:1.8},{key:'category',label:'Category'},{key:'status',label:'Status'},{key:'opening',label:'Opening Balance',type:'money'},{key:'debit',label:'Debit · Paid',type:'money'},{key:'credit',label:'Credit · Fees',type:'money'},{key:'balance',label:'Closing Balance',type:'money'},{key:'position',label:'Account Position',width:1.4}],
    rows:accounts.map(a=>({name:a.name,category:crewCategoryLabel(a.category),status:a.archived?'Archived':a.active?'Active':'Inactive',opening:a.openingCents/100,debit:a.debitCents/100,credit:a.creditCents/100,balance:a.balanceCents/100,position:crewBalanceLabel(a.balanceCents)})),
    summary:[{label:'Opening · shown accounts',value:sum(accounts,a=>a.openingCents),type:'money'},{label:'Paid · shown accounts',value:sum(accounts,a=>a.debitCents),type:'money'},{label:'Fees · shown accounts',value:sum(accounts,a=>a.creditCents),type:'money'},{label:'Closing · shown accounts',value:sum(accounts,a=>a.balanceCents),type:'money'}],footer};
}

export function crewStatementReport(account:CrewLedgerAccount,entries:CrewLedgerEntry[],period:string):FinanceReport {
  const movements=entries.filter(e=>!e.isOpening);
  return {title:`Talent Statement · ${account.name}`,subtitle:`${period} · EGP · ${movements.length} movements shown`,filename:`FMG-Talent-${account.crewId}-${period}`,currency:'EGP',language:'en',direction:'ltr',landscape:true,
    columns:[{key:'date',label:'Date',type:'date',width:.9},{key:'category',label:'Category / Source',width:1.2},{key:'description',label:'Description',width:2},{key:'reference',label:'Work Order / Reference',width:1.3},{key:'method',label:'Payment Method',width:1},{key:'debit',label:'Debit · Paid',type:'money'},{key:'credit',label:'Credit · Fees',type:'money'},{key:'balance',label:'Running Balance',type:'money'}],
    rows:entries.map(e=>({date:e.date,category:e.isOpening?'Opening Balance':`${e.category}\n${e.source==='work_order'?'Work order':'Manual entry'}`,description:e.description,reference:[...new Set([e.orderCode,e.reference].filter(Boolean))].join(' / '),method:e.paymentMethod,debit:e.isOpening?null:e.debitCents/100,credit:e.isOpening?null:e.creditCents/100,balance:e.balanceCents/100})),
    summary:[{label:'Opening · full period',value:account.openingCents/100,type:'money'},{label:'Paid · shown movements',value:sum(movements,e=>e.debitCents),type:'money'},{label:'Fees · shown movements',value:sum(movements,e=>e.creditCents),type:'money'},{label:'Closing · full period',value:account.balanceCents/100,type:'money'}],footer:`${footer} Running and closing balances include the full period, including movements hidden by search.`};
}

export function crewWorkOrdersReport(assignments:CrewLedgerAssignment[],period:string,name?:string):FinanceReport {
  return {title:name?`Work Orders · ${name}`:'Talent Work Order Links',subtitle:`${period} · ${assignments.length} resources shown`,filename:`FMG-Talent-Work-Orders-${period}`,currency:'EGP',language:'en',direction:'ltr',landscape:true,
    columns:[{key:'date',label:'Shoot Date',type:'date'},{key:'order',label:'Work Order'},{key:'client',label:'Client / Shoot',width:1.6},{key:'resource',label:'Talent / Crew',width:1.6},{key:'fee',label:'Agreed Fee · EGP',type:'money'},{key:'status',label:'Status',width:1.3}],
    rows:assignments.map(a=>({date:a.workDate,order:a.orderCode,client:a.clientName,resource:a.resourceName,fee:a.feeCents===null?null:a.feeCents/100,status:!a.sourceActive?'Removed from source':a.crewId===null?'Needs a directory link':a.feeCents===null?'Fee not set':'Confirmed'})),
    summary:[{label:'Confirmed active fees shown',value:sum(assignments.filter(a=>a.sourceActive&&a.crewId!==null),a=>a.feeCents??0),type:'money'},{label:'Awaiting fee / link',value:assignments.filter(a=>a.sourceActive&&(a.feeCents===null||a.crewId===null)).length,type:'number'}],footer:'Unconfirmed fees are not included in the account balance. Removed resources retain their reference for review; their former fee is excluded. Customer invoice prices are unchanged.'};
}
