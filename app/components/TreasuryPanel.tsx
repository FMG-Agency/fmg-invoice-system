"use client";
import { useEffect,useId,useRef,useState } from 'react';
import { ArrowDownLeft,ArrowUpRight,ArrowLeftRight,Wallet,Plus,Pencil,Trash2,RefreshCw,X,Search,Layers3,History,CheckCircle2,Ban } from 'lucide-react';
import type { TreasuryState,TreasuryEntry,TreasuryKind } from '../lib/treasury';
import styles from './TreasuryPanel.module.css';
import { FinanceExportButton } from './FinanceExportButton';
import { treasuryReport,treasuryTransfersReport } from '../lib/finance-reports';
import { summarizeTreasuryEntries } from '../lib/finance-totals';
import { matchesFilter } from '../lib/filters';
import { MultiSelectFilter } from './MultiSelectFilter';
const money=(c:number)=>new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}).format(c/100);
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const monthTitle=(m:string)=>new Intl.DateTimeFormat('ar-EG',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(m+'-01T12:00:00Z'));
const lastDay=(m:string)=>{const[y,n]=m.split('-').map(Number);return new Date(Date.UTC(y,n,0)).toISOString().slice(0,10);};
type Draft={id:string;editing:boolean;date:string;kind:TreasuryKind;categoryId:string;subcategoryId:string;methodId:string;amount:string;amountSign:1|-1;description:string;party:string;reference:string;clientId:string;workOrderId:string;postToClientAccount:boolean};
type OpeningDraft={methodId:number|null;name:string;amount:string}[];
type MethodBalance={methodId:number|null;methodName:string;openingCents:number;incomeCents:number;expenseCents:number;closingCents:number};
type TransferRecord=NonNullable<TreasuryState['transfers']>[number];
type TransferDraft={id:string;editing:boolean;version:number;original:TransferRecord|null;date:string;fromMethodId:string;toMethodId:string;amount:string;note:string;reference:string};
function cairoTimestamp(value:string) {
 if(!value)return '—';
 const normalized=value.replace(' ','T');
 const date=new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(normalized)?normalized:normalized+'Z');
 return Number.isNaN(date.getTime())?'—':new Intl.DateTimeFormat('ar-EG',{timeZone:'Africa/Cairo',dateStyle:'medium',timeStyle:'short'}).format(date);
}
function availableAtDate(state:TreasuryState,methodId:number,date:string,excludedTransferId?:string) {
 const opening=state.balances.find(balance=>balance.methodId===methodId)?.openingCents||0;
 const movements=state.entries.filter(entry=>entry.methodId===methodId&&entry.date<=date).reduce((sum,entry)=>sum+(entry.kind==='income'?entry.amountCents:-entry.amountCents),0);
 const transfers=(state.transfers||[]).filter(transfer=>!transfer.cancelledAt&&transfer.id!==excludedTransferId&&transfer.date<=date).reduce((sum,transfer)=>sum+(transfer.toMethodId===methodId?transfer.amountCents:0)-(transfer.fromMethodId===methodId?transfer.amountCents:0),0);
 return opening+movements+transfers;
}
const openingLimit=100000000000;
function parseOpeningCents(input:string):number|null {
 const value=input.trim().replace(/[٠-٩]/g,char=>String(char.charCodeAt(0)-1632)).replace(/[۰-۹]/g,char=>String(char.charCodeAt(0)-1776)).replace(/٫/g,'.');
 if(!value)return 0;
 if(!/^-?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value))return null;
 const negative=value.startsWith('-'),[whole,fraction='']=value.replace(/^-/, '').split('.');
 const cents=Number(whole||0)*100+Number(fraction.padEnd(2,'0'));
 return Number.isSafeInteger(cents)&&cents<=openingLimit?(negative?-cents:cents):null;
}
function openingFromBalances(methods:{id:number;name:string}[],balances:MethodBalance[],carry=false):OpeningDraft {
 const amount=(balance:MethodBalance|undefined)=>String((balance?(carry?balance.closingCents:balance.openingCents):0)/100);
 const rows=methods.map(method=>({methodId:method.id as number|null,name:method.name,amount:amount(balances.find(balance=>balance.methodId===method.id))}));
 const legacy=balances.find(balance=>balance.methodId===null);
 if(legacy&&(carry?legacy.closingCents:legacy.openingCents)!==0)rows.push({methodId:null,name:legacy.methodName||'غير موزع',amount:amount(legacy)});
 return rows;
}
function Dialog({title,onClose,children}:{title:string;onClose:()=>void;children:React.ReactNode}) {
 const ref=useRef<HTMLDialogElement>(null),titleId=useId();useEffect(()=>{ref.current?.showModal();},[]);
 return <dialog ref={ref} className={styles.dialog} dir="rtl" aria-labelledby={titleId} onCancel={e=>{e.preventDefault();onClose();}}><header><div><span>FMG · TREASURY</span><h2 id={titleId}>{title}</h2></div><button type="button" onClick={onClose} aria-label="إغلاق"><X size={19}/></button></header>{children}</dialog>;
}
function OptionField({label,addLabel,value,options,busy,disabled=false,onChange,onAdd}:{label:string;addLabel:string;value:string;options:{id:number;name:string}[];busy:boolean;disabled?:boolean;onChange:(value:string)=>void;onAdd:(name:string)=>Promise<boolean>}) {
 const id=useId();const[adding,setAdding]=useState(false),[name,setName]=useState('');
 async function save(){if(busy||!name.trim())return;if(await onAdd(name.trim())){setName('');setAdding(false);}}
 return <div className={styles.optionField}>
  <div className={styles.optionHeading}><label htmlFor={id}>{label}</label><button type="button" className={styles.addOption} disabled={busy||disabled} aria-expanded={adding} aria-controls={id+'-editor'} onClick={()=>setAdding(v=>!v)}><Plus size={14}/>{addLabel}</button></div>
  <select id={id} required value={value} disabled={busy||disabled} onChange={e=>onChange(e.target.value)}><option value="" disabled>{disabled?'اختر التصنيف الرئيسي أولًا':'اختر '+label}</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>
  {adding&&<div className={styles.optionEditor} id={id+'-editor'}><label htmlFor={id+'-name'}>الاسم الجديد</label><input id={id+'-name'} autoFocus maxLength={80} disabled={busy} value={name} placeholder="اكتب الاسم هنا…" onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void save();}}}/><div><button type="button" className={styles.primary} disabled={busy||!name.trim()} onClick={()=>void save()}>{busy?'جاري الإضافة…':'إضافة واختيار'}</button><button type="button" disabled={busy} onClick={()=>{setAdding(false);setName('');}}>إلغاء</button></div></div>}
 </div>;
}
function TransferHistory({state,transfers,month,busy,showToast,onCancel,onEdit,onDelete}:{state:TreasuryState;transfers:TransferRecord[];month:string;busy:boolean;showToast:(text:string)=>void;onCancel:(transfer:TransferRecord)=>void;onEdit:(transfer:TransferRecord)=>void;onDelete:(transfer:TransferRecord)=>void}) {
 const[query,setQuery]=useState(''),[status,setStatus]=useState<string[]>([]);
 const rows=transfers.filter(transfer=>matchesFilter(status,transfer.cancelledAt?'cancelled':'active')&&[transfer.fromMethodName,transfer.toMethodName,transfer.note,transfer.reference,transfer.author,transfer.date,transfer.cancellationReason].join(' ').toLocaleLowerCase().includes(query.toLocaleLowerCase())).sort((left,right)=>right.date.localeCompare(left.date)||right.createdAt.localeCompare(left.createdAt)||right.id.localeCompare(left.id));
 const active=transfers.filter(transfer=>!transfer.cancelledAt);
 const shownActive=rows.filter(transfer=>!transfer.cancelledAt);
 const shownTransferredCents=shownActive.reduce((total,transfer)=>total+transfer.amountCents,0);
 return <div className={styles.transferHistory}>
  <div className={styles.transferHistoryIntro}><span><ArrowLeftRight size={18}/></span><div><strong>تحويلات داخل الخزنة</strong><p>تغيّر توزيع الرصيد بين طرق الدفع. إجمالي الخزنة والإيرادات والمصروفات يظل كما هو.</p></div><FinanceExportButton label="تصدير التحويلات" disabled={busy} getReport={()=>treasuryTransfersReport(state,rows,monthTitle(month))} onSuccess={showToast}/></div>
  <div className={styles.transferFilters}><label className={styles.search}><Search size={16}/><input aria-label="بحث في سجل التحويلات" placeholder="بحث بالطريقة، الملاحظة أو المرجع…" value={query} onChange={event=>setQuery(event.target.value)}/></label><MultiSelectFilter label="حالة التحويل" ariaLabel="حالة التحويل" value={status} onChange={setStatus} allLabel={`كل التحويلات · ${transfers.length}`} options={[{value:"active",label:`المسجلة · ${active.length}`},{value:"cancelled",label:`الملغاة · ${transfers.length-active.length}`}]} /></div>
  <div className={styles.caption}><span><b>{rows.length}</b> تحويل ظاهر · {monthTitle(month)}</span><span>الأحدث أولًا · وقت التسجيل بتوقيت القاهرة</span></div>
  {rows.length?<div className={`${styles.scroll} ${styles.transferScroll}`} tabIndex={0} role="region" aria-label="سجل التحويلات قابل للتمرير"><table><thead><tr><th>التاريخ</th><th>من / إلى</th><th>المبلغ · EGP</th><th>الملاحظة / المرجع</th><th>سجّله / وقت التسجيل</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>{rows.map(transfer=><tr key={transfer.id} className={transfer.cancelledAt?styles.transferCancelledRow:''}><td className={styles.date}>{transfer.date}</td><td><div className={styles.transferRoute}><span><small>من</small><strong>{transfer.fromMethodName}</strong></span><ArrowLeftRight size={15}/><span><small>إلى</small><strong>{transfer.toMethodName}</strong></span></div></td><td className={styles.amount}><strong><bdi>{money(transfer.amountCents)}</bdi></strong></td><td className={styles.transferNote}><strong>{transfer.note||'تحويل داخلي'}</strong>{transfer.reference&&<small>المرجع: <bdi>{transfer.reference}</bdi></small>}</td><td><strong>{transfer.author}</strong><small>{cairoTimestamp(transfer.createdAt)}</small>{transfer.updatedAt&&<small className={styles.transferUpdated}>عُدّل بواسطة {transfer.updatedBy||'—'}<br/>{cairoTimestamp(transfer.updatedAt)}</small>}</td><td><span className={transfer.cancelledAt?styles.transferCancelledBadge:styles.transferActiveBadge}>{transfer.cancelledAt?<Ban size={12}/>:<CheckCircle2 size={12}/>}{transfer.cancelledAt?'ملغى':'مسجّل'}</span>{transfer.cancelledAt&&<><small>ألغاه: {transfer.cancelledBy||'—'} · {cairoTimestamp(transfer.cancelledAt)}</small><small className={styles.transferCancellationReason}>{transfer.cancellationReason}</small></>}</td><td><div className={styles.transferActions}>{!transfer.cancelledAt&&<button type="button" disabled={busy} onClick={()=>onEdit(transfer)} aria-label={`تعديل تحويل ${money(transfer.amountCents)} من ${transfer.fromMethodName} إلى ${transfer.toMethodName}`}><Pencil size={14}/>تعديل</button>}<button type="button" className={styles.deleteTransferButton} disabled={busy} onClick={()=>onDelete(transfer)} aria-label={`حذف تحويل ${money(transfer.amountCents)} من ${transfer.fromMethodName} إلى ${transfer.toMethodName}`}><Trash2 size={14}/>حذف</button>{!transfer.cancelledAt&&<button type="button" className={styles.cancelTransferButton} disabled={busy} onClick={()=>onCancel(transfer)} aria-label={`إلغاء تحويل ${money(transfer.amountCents)} من ${transfer.fromMethodName} إلى ${transfer.toMethodName}`}><Ban size={14}/>إلغاء مع إبقائه</button>}</div></td></tr>)}</tbody><tfoot><tr className={styles.filteredTotalRow}><td colSpan={2}>إجمالي التحويلات المسجّلة الظاهرة</td><td className={styles.amount}><bdi>{money(shownTransferredCents)}</bdi></td><td colSpan={4}><small>{shownActive.length} تحويل مسجّل · الملغاة مستبعدة</small></td></tr></tfoot></table></div>:<div className={styles.empty}><ArrowLeftRight size={30}/><h3>{transfers.length?'مفيش تحويلات مطابقة':'لسه مفيش تحويلات في الشهر ده'}</h3><p>{transfers.length?'غيّر البحث أو فلتر الحالة.':'سجّل تحويلًا بين InstaPay والنقدي أو أي طريقتين دفع.'}</p></div>}
  <section className={styles.filteredSummary} aria-label="إجمالي التحويلات الظاهرة" aria-live="polite" aria-atomic="true"><div className={styles.filteredSummaryHeading}><strong>إجمالي التحويلات الظاهرة</strong><span>{shownActive.length} مسجّل · {rows.length-shownActive.length} ملغى</span></div><dl><div><dt>إجمالي المسجّل · EGP</dt><dd><bdi>{money(shownTransferredCents)}</bdi></dd></div></dl><p>التحويلات الملغاة مستبعدة. التحويل الداخلي لا يغيّر إجمالي رصيد الخزنة.</p></section>
 </div>;
}
export function TreasuryPanel({showToast,clientRevision=''}:{showToast:(text:string)=>void;clientRevision?:string}) {
 const amountId=useId();
 const[month,setMonth]=useState(today().slice(0,7)),[state,setState]=useState<TreasuryState|null>(null),[loadedRequest,setLoadedRequest]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[reload,setReload]=useState(0);
 const[draft,setDraft]=useState<Draft|null>(null),[opening,setOpening]=useState<OpeningDraft|null>(null);
 const[transferDraft,setTransferDraft]=useState<TransferDraft|null>(null),[cancelTransfer,setCancelTransfer]=useState<{transfer:TransferRecord;reason:string;conflict:boolean}|null>(null);
 const[transferConflict,setTransferConflict]=useState(false),[deleteTransfer,setDeleteTransfer]=useState<{transfer:TransferRecord;version:number;conflict:boolean}|null>(null);
 const[ledgerTab,setLedgerTab]=useState<'entries'|'transfers'>('entries');
 const[query,setQuery]=useState(''),[kind,setKind]=useState<string[]>([]),[category,setCategory]=useState<string[]>([]),[subcategory,setSubcategory]=useState<string[]>([]),[method,setMethod]=useState<string[]>([]);
 const activeMonth=useRef(month),mutationLock=useRef(false);const loading=loadedRequest!==month+':'+reload;
 const directoryLoad=useRef<AbortController|null>(null),loadedDirectoryRequest=useRef<string|null>(null);
 const loadedFinancialRequest=useRef<string|null>(null);
 useEffect(()=>{
  const financialRequest=month+':'+reload;
  const requestKey=financialRequest+':'+clientRevision;
  if(busy||loadedDirectoryRequest.current===requestKey)return;
  const directoryOnly=loadedFinancialRequest.current===financialRequest;
  const controller=new AbortController();
  directoryLoad.current=controller;
  const changedMonth=activeMonth.current!==month;
  activeMonth.current=month;
  fetch('/api/treasury?month='+month,{signal:controller.signal,cache:'no-store'}).then(async r=>{
   const data=await r.json() as TreasuryState & {error?:string};
   if(!r.ok)throw new Error(data.error||'تعذر تحميل الخزنة');
   return data;
  }).then(data=>{
   if(controller.signal.aborted)return;
   loadedDirectoryRequest.current=requestKey;
   loadedFinancialRequest.current=financialRequest;
   // Refresh names/options without advancing a draft's financial snapshot or
   // concurrency version. Explicit month/reload requests still replace it all.
   setState(current=>directoryOnly&&current?.month===month?{...current,clients:data.clients,orders:data.orders}:data);setError('');
   if(changedMonth){setCategory([]);setSubcategory([]);setKind([]);setMethod([]);setQuery('');}
  }).catch(e=>{
   if(!controller.signal.aborted){setError(e.message);setState(current=>current?.month===month?current:null);}
  }).finally(()=>{if(!controller.signal.aborted)setLoadedRequest(month+':'+reload);});
  return()=>controller.abort();
 },[month,reload,clientRevision,busy]);
 async function send(body:Record<string,unknown>,expectedVersion?:number) {
  if(mutationLock.current)return false;
  directoryLoad.current?.abort();
  mutationLock.current=true;setBusy(true);setError('');const target=month;
  try{
   const response=await fetch('/api/treasury',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,month,version:expectedVersion??state?.version??0})});
   const data=await response.json() as TreasuryState & {error?:string};
   if(!response.ok){
    if(response.status===409){
     if(body.action==='editTransfer')setTransferConflict(true);
     if(body.action==='cancelTransfer')setCancelTransfer(current=>current?{...current,conflict:true}:current);
     if(body.action==='deleteTransfer')setDeleteTransfer(current=>current?{...current,conflict:true}:current);
     try{const fresh=await fetch('/api/treasury?month='+target,{cache:'no-store'});if(fresh.ok&&activeMonth.current===target)setState(await fresh.json() as TreasuryState);}catch{/* Keep the draft and original version if refresh fails. */}
    }
    throw new Error(data.error||'تعذر الحفظ');
   }
   if(activeMonth.current===target)setState(data);return data;
  }catch(error){setError(error instanceof Error?error.message:'تعذر الحفظ');return false;}
  finally{mutationLock.current=false;setBusy(false);}
 }
 async function reloadTransferOriginal(mode:'edit'|'delete') {
  const id=mode==='edit'?transferDraft?.id:deleteTransfer?.transfer.id;
  if(!id||mutationLock.current)return;
  directoryLoad.current?.abort();
  mutationLock.current=true;setBusy(true);setError('');const target=month;
  try{
   const response=await fetch('/api/treasury?month='+target,{cache:'no-store'});
   const fresh=await response.json() as TreasuryState & {error?:string};
   if(!response.ok)throw new Error(fresh.error||'تعذر تحميل التحويل الحالي.');
   if(activeMonth.current!==target)return;
   setState(fresh);
   const original=fresh.transfers?.find(transfer=>transfer.id===id);
   if(!original)throw new Error('التحويل غير موجود حاليًا. ربما نُقل إلى سلة المحذوفات؛ أغلق النافذة وراجع السجل.');
   if(mode==='edit'){
    if(original.cancelledAt)throw new Error('تم إلغاء التحويل، ولم يعد قابلًا للتعديل. يمكنك حذفه من السجل.');
    setTransferDraft(current=>current?.id===id?{...current,original,version:fresh.version}:current);setTransferConflict(false);
    showToast('تم تحميل النسخة الحالية. تعديلاتك المكتوبة محفوظة؛ راجعها قبل الحفظ.');
   }else{
    setDeleteTransfer({transfer:original,version:fresh.version,conflict:false});showToast('تم تحميل بيانات التحويل الحالية. راجعها قبل تأكيد الحذف.');
   }
  }catch(error){setError(error instanceof Error?error.message:'تعذر تحديث التحويل.');}
  finally{mutationLock.current=false;setBusy(false);}
 }
 async function addOption(name:string,optionKind:TreasuryKind|'method',parentId?:number) {
  const data=await send(optionKind==='method'?{action:'method',name}:parentId?{action:'subcategory',kind:optionKind,categoryId:parentId,name}:{action:'category',kind:optionKind,name});
  if(!data)return false;
  const options=optionKind==='method'?data.methods:parentId?data.subcategories.filter(c=>c.categoryId===parentId):data.categories.filter(c=>c.kind===optionKind);
  const added=options.find(o=>o.name.toLowerCase()===name.toLowerCase());
  if(added)setDraft(current=>{
   if(!current)return null;
   if(optionKind==='method')return {...current,methodId:String(added.id)};
   if(current.kind!==optionKind)return current;
   if(parentId)return Number(current.categoryId)===parentId?{...current,subcategoryId:String(added.id)}:current;
   return {...current,categoryId:String(added.id),subcategoryId:''};
  });
  showToast(optionKind==='method'?'تمت إضافة واختيار طريقة الدفع.':'تمت إضافة واختيار التصنيف.');
  return true;
 }
 function editOpening(){if(!state)return;setError('');setOpening(openingFromBalances(state.methods,state.balances));}
 function newTransfer(){
  if(!state?.openingSet){editOpening();return;}
  const from=state.methods.find(method=>/insta\s*pay|انستا\s*باي/i.test(method.name))||state.methods[0];
  const to=state.methods.find(method=>method.id!==from?.id&&/نقدي|نقدى|كاش|cash/i.test(method.name))||state.methods.find(method=>method.id!==from?.id);
  if(!from||!to){setError('أضف طريقتين دفع مختلفتين أولًا.');return;}
  setError('');setTransferConflict(false);setTransferDraft({id:crypto.randomUUID(),editing:false,version:state.version,original:null,date:today().startsWith(month)?today():month+'-01',fromMethodId:String(from.id),toMethodId:String(to.id),amount:'',note:'',reference:''});
 }
 function editTransfer(transfer:TransferRecord){
  if(!state||transfer.cancelledAt)return;
  setError('');setTransferConflict(false);setTransferDraft({id:transfer.id,editing:true,version:state.version,original:transfer,date:transfer.date,fromMethodId:String(transfer.fromMethodId),toMethodId:String(transfer.toMethodId),amount:(transfer.amountCents/100).toFixed(2),note:transfer.note,reference:transfer.reference});
 }
 function newEntry(k:TreasuryKind){if(!state?.openingSet){editOpening();return;}setError('');setDraft({id:crypto.randomUUID(),editing:false,date:today().startsWith(month)?today():month+'-01',kind:k,categoryId:'',subcategoryId:'',methodId:String(state.methods[0]?.id||''),amount:'',amountSign:1,description:'',party:'',reference:'',clientId:'',workOrderId:'',postToClientAccount:true});}
 function edit(e:TreasuryEntry){setError('');setDraft({id:e.id,editing:true,date:e.date,kind:e.kind,categoryId:String(e.categoryId),subcategoryId:e.subcategoryId?String(e.subcategoryId):'',methodId:String(e.methodId),amount:String(Math.abs(e.amountCents)/100),amountSign:e.amountCents<0?-1:1,description:e.description,party:e.party,reference:e.reference,clientId:e.clientId?String(e.clientId):'',workOrderId:e.workOrderId?String(e.workOrderId):'',postToClientAccount:Boolean(e.postToClientAccount)});}
 function changeAmount(input:string){setDraft(current=>{if(!current)return current;const value=input.replace(/−/g,'-');if(/^\s*[+-]/.test(value))return {...current,amount:value.replace(/^\s*[+-]/,''),amountSign:value.trimStart().startsWith('-')?-1:1};return {...current,amount:value};});}
 async function remove(e:TreasuryEntry){if(!window.confirm('حذف حركة «'+e.description+'»؟ الرصيد بعد الحركة هيتحسب من جديد.'))return;if(await send({action:'delete',id:e.id}))showToast('تم حذف الحركة وإعادة حساب الرصيد.');}
 const rows=state?.entries.filter(e=>matchesFilter(kind,e.kind)&&matchesFilter(category,e.categoryId)&&matchesFilter(subcategory,String(e.subcategoryId))&&matchesFilter(method,e.methodId)&&[e.description,e.party,e.reference,e.categoryName,e.subcategoryName,e.date,e.workOrderId?`WO-${String(e.workOrderId).padStart(4,'0')}`:'',state.clients.find(c=>c.id===e.clientId)?.name||''].join(' ').toLowerCase().includes(query.toLowerCase()))||[];
 const filtered=kind.length>0||category.length>0||subcategory.length>0||method.length>0||query!=='';
 const visibleTotals=summarizeTreasuryEntries(rows);
 const filterLabel=[kind.map(value=>value==='income'?'الإيرادات':'المصروفات').join('، '),category.map(value=>state?.categories.find(item=>String(item.id)===value)?.name).filter(Boolean).join('، '),subcategory.map(value=>state?.subcategories.find(item=>String(item.id)===value)?.name).filter(Boolean).join('، '),method.map(value=>state?.methods.find(item=>String(item.id)===value)?.name).filter(Boolean).join('، '),query.trim()?'بحث: '+query.trim():''].filter(Boolean).join(' · ');
 const feedback=error&&<p className={styles.error} role="alert">{error}</p>;
 const openingValues=opening?.map(row=>parseOpeningCents(row.amount))||[];
 const openingTotal=openingValues.some(value=>value===null)?null:openingValues.reduce<number>((total,value)=>total+(value||0),0);
 const openingValid=openingTotal!==null&&Number.isSafeInteger(openingTotal)&&Math.abs(openingTotal)<=openingLimit;
 const draftMagnitude=draft?parseOpeningCents(draft.amount):null;
 const draftAmountValid=draftMagnitude!==null&&draftMagnitude>0;
 const transferCents=transferDraft?parseOpeningCents(transferDraft.amount):null;
 const transferFrom=state?.balances.find(balance=>String(balance.methodId)===transferDraft?.fromMethodId);
 const transferTo=state?.balances.find(balance=>String(balance.methodId)===transferDraft?.toMethodId);
 const transferAvailable=state&&transferDraft?availableAtDate(state,Number(transferDraft.fromMethodId),transferDraft.date,transferDraft.editing?transferDraft.id:undefined):0;
 const transferAmountValid=transferCents!==null&&transferCents>0;
 const transferFinancialUnchanged=Boolean(transferDraft?.original&&transferDraft.date===transferDraft.original.date&&Number(transferDraft.fromMethodId)===transferDraft.original.fromMethodId&&Number(transferDraft.toMethodId)===transferDraft.original.toMethodId&&transferCents===transferDraft.original.amountCents);
 const transferValid=!transferConflict&&transferAmountValid&&(transferFinancialUnchanged||transferCents<=transferAvailable)&&Boolean(transferFrom&&transferTo&&transferFrom.methodId!==transferTo.methodId);
 const previewMethodIds=new Set([transferFrom?.methodId,transferTo?.methodId,transferDraft?.original?.fromMethodId,transferDraft?.original?.toMethodId]);
 const transferPreview=(state?.balances||[]).filter(balance=>balance.methodId!==null&&previewMethodIds.has(balance.methodId)).map(balance=>{
  const original=transferDraft?.original;
  const undo=original&&!original.cancelledAt?(original.fromMethodId===balance.methodId?original.amountCents:0)-(original.toMethodId===balance.methodId?original.amountCents:0):0;
  const applied=transferAmountValid&&transferCents!==null?(transferTo?.methodId===balance.methodId?transferCents:0)-(transferFrom?.methodId===balance.methodId?transferCents:0):0;
  return {balance,delta:undo+applied};
 });
 return <div className={styles.workspace} dir="rtl" data-auto-reload-blocked={draft||opening||transferDraft||cancelTransfer||deleteTransfer||busy?'true':undefined}>
  <section className={styles.hero}><div className={styles.identity}><span className={styles.icon}><Wallet size={26}/></span><div><small>FMG FINANCE · EGP</small><h2>الخزنة</h2><p>كل حركة واضحة. وكل رصيد محسوب.</p></div></div><div className={styles.month}><label>الشهر<input type="month" aria-label="شهر الخزنة" min="2000-01" max="2099-12" value={month} disabled={busy} onChange={e=>{if(/^20\d{2}-\d{2}$/.test(e.target.value))setMonth(e.target.value);}}/></label><button title="تحديث" aria-label="تحديث الخزنة" disabled={busy||loading} onClick={()=>setReload(n=>n+1)}><RefreshCw size={18}/></button></div></section>
  {!draft&&opening===null&&!transferDraft&&!cancelTransfer&&!deleteTransfer&&feedback}
  {loading?<div className={styles.empty} role="status">جاري تحميل حركات الشهر…</div>:!state?<div className={styles.empty}><p>تعذر فتح الخزنة.</p><button onClick={()=>setReload(n=>n+1)}>إعادة المحاولة</button></div>:<>
   <section className={styles.stats}><article><span>رصيد أول الشهر</span><strong>{money(state.openingCents)}<small>EGP</small></strong><button onClick={editOpening}><Pencil size={13}/>{state.openingSet?'تعديل الرصيد':'إدخال الرصيد'}</button></article><article className={state.incomeCents<0?styles.expense:styles.income}><span><ArrowDownLeft size={16}/>إجمالي الإيرادات</span><strong><bdi>{money(state.incomeCents)}</bdi><small>EGP</small></strong><small>{state.entries.filter(e=>e.kind==='income').length} حركة خلال الشهر</small></article><article className={state.expenseCents<0?styles.income:styles.expense}><span><ArrowUpRight size={16}/>إجمالي المصروفات</span><strong><bdi>{money(state.expenseCents)}</bdi><small>EGP</small></strong><small>{state.entries.filter(e=>e.kind==='expense').length} حركة خلال الشهر</small></article><article className={styles.balance}><span>الرصيد الختامي المحسوب</span><strong>{money(state.closingCents)}<small>EGP</small></strong><small>رصيد افتتاحي + إيرادات − مصروفات</small></article></section>
   <section className={styles.methodSection} aria-label="أرصدة الخزنة حسب طريقة الدفع">
    <header className={styles.methodHeading}><div><small>PAYMENT METHOD BALANCES</small><h3>كل رصيد في مكانه</h3><p>أرصدة {monthTitle(month)} كاملة لكل طريقة دفع، ولا تتغير مع فلاتر الحركات.</p></div><button type="button" disabled={busy} onClick={editOpening}><Layers3 size={16}/>توزيع رصيد أول الشهر</button></header>
    <div className={styles.methodGrid}>{state.balances.filter(balance=>balance.methodId!==null||balance.openingCents!==0||balance.closingCents!==0).map(balance=><article key={balance.methodId??'unallocated'} className={styles.methodCard+' '+(balance.methodId===null?styles.unallocatedCard:'')}>
     <div className={styles.methodIdentity}><span><Wallet size={18}/></span><h4>{balance.methodName}</h4>{balance.methodId===null&&<small>رصيد قديم غير موزع</small>}</div>
     <div className={styles.methodClosing+' '+(balance.closingCents<0?styles.negativeBalance:'')}><small>رصيد آخر الشهر</small><strong><bdi>{money(balance.closingCents)}</bdi><span>EGP</span></strong>{balance.closingCents<0&&<em>رصيد سالب</em>}</div>
     <dl className={styles.methodBreakdown}><div><dt>أول الشهر</dt><dd><bdi>{money(balance.openingCents)}</bdi></dd></div><div><dt><ArrowDownLeft size={12}/>إيراد</dt><dd className={balance.incomeCents<0?styles.expense:styles.income}><bdi>{money(balance.incomeCents)}</bdi></dd></div><div><dt><ArrowUpRight size={12}/>مصروف</dt><dd className={balance.expenseCents<0?styles.income:styles.expense}><bdi>{money(balance.expenseCents)}</bdi></dd></div></dl>
     {balance.methodId!==null&&<dl className={styles.methodTransfers}><div><dt>تحويل وارد</dt><dd className={styles.income}><bdi>{money(balance.transferInCents||0)}</bdi></dd></div><div><dt>تحويل صادر</dt><dd className={styles.expense}><bdi>{money(balance.transferOutCents||0)}</bdi></dd></div></dl>}
    </article>)}</div>
    {state.balances.some(balance=>balance.methodId===null&&balance.openingCents!==0)&&<p className={styles.methodNotice}>الرصيد غير الموزع محفوظ ضمن الإجمالي. وزّعه على طرق الدفع من «توزيع رصيد أول الشهر».</p>}
   </section>
   {!state.openingSet&&<div className={styles.setup}><div><strong>ابدأ {monthTitle(month)} برصيد واضح</strong><p>أدخل الرصيد الافتتاحي أولًا، حتى لو صفر، وبعدها سجّل الإيرادات والمصروفات.</p></div><button className={styles.primary} onClick={editOpening}>تحديد رصيد أول الشهر</button></div>}
   <section className={styles.ledger}><header className={styles.toolbar}><div><small>MONTHLY CASHBOOK</small><h3>{ledgerTab==='transfers'?'سجل تحويلات':'حركات'} {monthTitle(month)}</h3></div><div className={styles.actions}>{ledgerTab==='entries'&&<><button className={styles.primary} onClick={()=>newEntry('income')} disabled={busy}><Plus size={16}/>إضافة إيراد</button><button onClick={()=>newEntry('expense')} disabled={busy}><Plus size={16}/>إضافة مصروف</button></>}<button className={ledgerTab==='transfers'?styles.primary:''} type="button" onClick={newTransfer} disabled={busy||state.methods.length<2}><ArrowLeftRight size={16}/>تحويل داخلي</button>{ledgerTab==='entries'&&<FinanceExportButton label="تصدير الظاهر" disabled={busy||loading} getReport={()=>treasuryReport(state,rows,monthTitle(month),filterLabel)} onSuccess={showToast}/>}</div></header>
    <div className={styles.ledgerTabs} role="tablist" aria-label="سجلات الخزنة"><button type="button" role="tab" aria-selected={ledgerTab==='entries'} className={ledgerTab==='entries'?styles.ledgerTabActive:''} onClick={()=>setLedgerTab('entries')}><Wallet size={16}/>الإيرادات والمصروفات <span>{state.entries.length}</span></button><button type="button" role="tab" aria-selected={ledgerTab==='transfers'} className={ledgerTab==='transfers'?styles.ledgerTabActive:''} onClick={()=>setLedgerTab('transfers')}><History size={16}/>سجل التحويلات <span>{state.transfers?.length||0}</span></button></div>
    {ledgerTab==='entries'?<>
    <div className={styles.filters}><label className={styles.search}><Search size={16}/><input aria-label="بحث في الحركات" placeholder="بحث بالبيان، العميل أو المرجع…" value={query} onChange={e=>setQuery(e.target.value)}/></label><MultiSelectFilter label="نوع الحركة" ariaLabel="نوع الحركة" value={kind} onChange={values=>{setKind(values);setCategory([]);setSubcategory([]);}} allLabel="كل الحركات" options={[{value:"income",label:"الإيرادات"},{value:"expense",label:"المصروفات"}]} /><MultiSelectFilter label="التصنيف الرئيسي" ariaLabel="فلترة التصنيف الرئيسي" value={category} onChange={values=>{setCategory(values);setSubcategory([]);}} allLabel="كل التصنيفات الرئيسية" options={state.categories.filter(c=>matchesFilter(kind,c.kind)).map(c=>({value:String(c.id),label:`${c.name} · ${c.kind==='income'?'إيراد':'مصروف'}`}))} /><MultiSelectFilter label="التصنيف الفرعي" ariaLabel="فلترة التصنيف الفرعي" value={subcategory} onChange={setSubcategory} allLabel="كل التصنيفات الفرعية" options={state.subcategories.filter(c=>matchesFilter(category,c.categoryId)&&state.categories.some(parent=>parent.id===c.categoryId&&matchesFilter(kind,parent.kind))).map(c=>({value:String(c.id),label:c.name}))} /><MultiSelectFilter label="طريقة الدفع" ariaLabel="طريقة الدفع" value={method} onChange={setMethod} allLabel="كل طرق الدفع" options={state.methods.map(m=>({value:String(m.id),label:m.name}))} /></div>
    <div className={styles.caption}><span><b>{rows.length}</b> حركة ظاهرة من {state.entries.length}</span><span>الأقدم أولًا · الرصيد يشمل كل الحركات السابقة، حتى مع الفلترة</span></div>
    <div className={styles.scroll} tabIndex={0} role="region" aria-label="جدول الخزنة قابل للتمرير"><table><thead><tr><th>#</th><th>التاريخ</th><th>البيان</th><th>التصنيف الرئيسي</th><th>التصنيف الفرعي</th><th>العميل / المستفيد</th><th>طريقة الدفع</th><th>إيراد</th><th>مصروف</th><th>الرصيد بعد الحركة</th><th>إجراءات</th></tr></thead><tbody><tr className={styles.openingRow}><td>—</td><td>{month}-01</td><td colSpan={7}>الرصيد الافتتاحي {state.openingSet?'':'· لم يتم تحديده'}</td><td className={styles.amount}>{money(state.openingCents)}</td><td/></tr>{rows.map(e=><tr key={e.id}><td>{state.entries.findIndex(r=>r.id===e.id)+1}</td><td className={styles.date}>{e.date}</td><td><strong>{e.description}</strong><small>سجّلها: {e.author}</small>{Boolean(e.postToClientAccount)&&<small>{e.amountCents<0?'إيراد مرتد في حساب العميل':'سداد مسجّل في حساب العميل'}</small>}</td><td><span className={e.kind==='income'?styles.tagIn:styles.tagOut}>{e.categoryName}</span></td><td>{e.subcategoryName||'—'}</td><td>{state.clients.find(c=>c.id===e.clientId)?.name||e.party||'—'}{e.workOrderId&&<small>WO-{String(e.workOrderId).padStart(4,'0')}</small>}</td><td>{e.methodName}{e.reference&&<small>{e.reference}</small>}</td><td className={`${styles.amount} ${e.amountCents<0?styles.expense:styles.income}`}>{e.kind==='income'?<bdi>{money(e.amountCents)}</bdi>:'—'}</td><td className={`${styles.amount} ${e.amountCents<0?styles.income:styles.expense}`}>{e.kind==='expense'?<bdi>{money(e.amountCents)}</bdi>:'—'}</td><td className={styles.amount}><strong>{money(e.balanceCents)}</strong></td><td><div className={styles.rowActions}><button aria-label={'تعديل '+e.description} disabled={busy} onClick={()=>edit(e)}><Pencil size={15}/></button><button aria-label={'حذف '+e.description} disabled={busy} onClick={()=>remove(e)}><Trash2 size={15}/></button></div></td></tr>)}</tbody><tfoot><tr className={styles.filteredTotalRow}><td colSpan={7}><strong>إجمالي الحركات الظاهرة</strong><small>{visibleTotals.count} حركة · EGP</small></td><td className={visibleTotals.incomeCents<0?styles.expense:styles.income}><bdi>{money(visibleTotals.incomeCents)}</bdi></td><td className={visibleTotals.expenseCents<0?styles.income:styles.expense}><bdi>{money(visibleTotals.expenseCents)}</bdi></td><td><small>صافي التغيير</small><bdi>{money(visibleTotals.netCents)}</bdi></td><td/></tr><tr className={styles.fullPeriodTotalRow}><td>—</td><td>{lastDay(month)}</td><td colSpan={5}>الرصيد الختامي للشهر كاملًا</td><td className={state.incomeCents<0?styles.expense:styles.income}><bdi>{money(state.incomeCents)}</bdi></td><td className={state.expenseCents<0?styles.income:styles.expense}><bdi>{money(state.expenseCents)}</bdi></td><td><bdi>{money(state.closingCents)}</bdi></td><td/></tr></tfoot></table></div>
    {!rows.length&&<div className={styles.empty}><Wallet size={30}/><h3>{filtered?'مفيش حركات مطابقة للفلاتر':'شهر جديد، بداية واضحة'}</h3><p>{filtered?'غيّر الفلاتر عشان تشوف باقي الحركات.':'الخزنة فاضية. ابدأ برصيد أول الشهر، وبعدها أضف أول إيراد أو مصروف.'}</p></div>}
    <section className={styles.filteredSummary} aria-label="إجمالي الحركات الظاهرة في الخزنة" aria-live="polite" aria-atomic="true"><div className={styles.filteredSummaryHeading}><strong>إجمالي الحركات الظاهرة</strong><span>{visibleTotals.count} حركة · EGP</span></div><dl><div><dt>الإيرادات</dt><dd className={visibleTotals.incomeCents<0?styles.expense:styles.income}><bdi>{money(visibleTotals.incomeCents)}</bdi></dd></div><div><dt>المصروفات</dt><dd className={visibleTotals.expenseCents<0?styles.income:styles.expense}><bdi>{money(visibleTotals.expenseCents)}</bdi></dd></div><div><dt>صافي التغيير</dt><dd><bdi>{money(visibleTotals.netCents)}</bdi></dd></div></dl><p>الإيرادات − المصروفات للحركات الظاهرة فقط، دون الرصيد الافتتاحي.</p></section>
    </>:<TransferHistory key={month} state={state} transfers={state.transfers||[]} month={month} busy={busy} showToast={showToast} onEdit={editTransfer} onDelete={transfer=>{setError('');setDeleteTransfer({transfer,version:state.version,conflict:false});}} onCancel={transfer=>{setError('');setCancelTransfer({transfer,reason:'',conflict:false});}}/>}
   </section><p className={styles.footnote}>الإيراد المرتبط بعميل مع تفعيل الربط بحسابه يُسجّل مرة واحدة: الموجب سداد في Credit، والسالب إيراد مرتد يُخصم من إجمالي السداد. تعديله أو حذفه يحدّث الحساب أيضًا. سداد الحساب لا يُوزّع على فاتورة بعينها تلقائيًا. الرصيد الافتتاحي للخزنة يُحفظ يدويًا لكل شهر.</p>
  </>}
  {transferDraft&&state&&<Dialog title={transferDraft.editing?'تعديل التحويل الداخلي':'تحويل داخلي بين الأرصدة'} onClose={()=>{if(!busy){setTransferDraft(null);setError('');}}}>
   <form className={styles.form+' '+styles.transferForm} onSubmit={async event=>{
    event.preventDefault();
    if(transferConflict)return;
    if(!transferValid||transferCents===null){setError('اختر طريقتين مختلفتين ومبلغًا أكبر من صفر لا يتجاوز الرصيد المتاح.');return;}
    const result=await send({action:transferDraft.editing?'editTransfer':'transfer',id:transferDraft.id,...(transferDraft.original?{expectedRevision:transferDraft.original.revision??0}:{}),date:transferDraft.date,fromMethodId:Number(transferDraft.fromMethodId),toMethodId:Number(transferDraft.toMethodId),amountCents:transferCents,note:transferDraft.note,reference:transferDraft.reference},transferDraft.editing?transferDraft.version:undefined);
    if(result){setTransferDraft(null);setLedgerTab('transfers');showToast(transferDraft.editing?'تم تعديل التحويل وإعادة حساب توزيع الأرصدة.':'تم تسجيل التحويل وتحديث توزيع الأرصدة.');}
   }}>
    {feedback}
    {transferConflict&&<div className={styles.transferConflict} role="alert"><strong>تغيّرت البيانات منذ فتح التحويل</strong><p>تعديلاتك المكتوبة محفوظة. حمّل النسخة الحالية وراجعها قبل إعادة الحفظ.</p><button type="button" disabled={busy} onClick={()=>void reloadTransferOriginal('edit')}><RefreshCw size={15}/>تحميل النسخة الحالية للمراجعة</button></div>}
    <p className={styles.transferIntro}>{transferDraft.editing?'التعديل يحدّث نفس التحويل ويعيد حساب الأرصدة مرة واحدة، مع الاحتفاظ باسم من سجّله ووقت التسجيل الأصلي.':'سجّل انتقال مبلغ بين طرق الدفع في الخزنة. نفس المبلغ يخرج من رصيد ويدخل في الآخر.'}</p>
    {transferDraft.original&&<div className={styles.transferOriginal}><span>النسخة المسجّلة التي تُعدّلها</span><strong><bdi>{money(transferDraft.original.amountCents)}</bdi> EGP · {transferDraft.original.fromMethodName} ← {transferDraft.original.toMethodName}</strong><small><bdi>{transferDraft.original.date}</bdi> · {transferDraft.original.author} · {cairoTimestamp(transferDraft.original.createdAt)}</small>{transferDraft.original.note&&<p>{transferDraft.original.note}</p>}{transferDraft.original.reference&&<small>المرجع: <bdi>{transferDraft.original.reference}</bdi></small>}{transferDraft.original.updatedAt&&<small>آخر تعديل: {transferDraft.original.updatedBy||'—'} · {cairoTimestamp(transferDraft.original.updatedAt)}</small>}</div>}
    <fieldset className={styles.transferFields} disabled={busy}>
     <div className={styles.transferDirection}><label>من رصيد<select aria-label="التحويل من" required value={transferDraft.fromMethodId} onChange={event=>setTransferDraft({...transferDraft,fromMethodId:event.target.value})}>{state.methods.filter(method=>String(method.id)!==transferDraft.toMethodId).map(method=><option key={method.id} value={method.id}>{method.name}</option>)}</select></label><button type="button" className={styles.swapTransfer} aria-label="عكس اتجاه التحويل" title="عكس اتجاه التحويل" onClick={()=>setTransferDraft({...transferDraft,fromMethodId:transferDraft.toMethodId,toMethodId:transferDraft.fromMethodId})}><ArrowLeftRight size={18}/></button><label>إلى رصيد<select aria-label="التحويل إلى" required value={transferDraft.toMethodId} onChange={event=>setTransferDraft({...transferDraft,toMethodId:event.target.value})}>{state.methods.filter(method=>String(method.id)!==transferDraft.fromMethodId).map(method=><option key={method.id} value={method.id}>{method.name}</option>)}</select></label></div>
     <div className={styles.formGrid}><label>تاريخ التحويل<input type="date" required min={month+'-01'} max={lastDay(month)} value={transferDraft.date} onChange={event=>setTransferDraft({...transferDraft,date:event.target.value})}/></label><label>مبلغ التحويل · EGP<input autoFocus type="text" inputMode="decimal" dir="ltr" required maxLength={20} placeholder="0.00" value={transferDraft.amount} aria-invalid={Boolean(transferDraft.amount)&&!transferAmountValid} onChange={event=>setTransferDraft({...transferDraft,amount:event.target.value})}/></label></div>
     {!transferConflict&&<div className={styles.transferAvailability}><span>المتاح في {transferFrom?.methodName||'رصيد المصدر'} بتاريخ <bdi>{transferDraft.date}</bdi>{transferDraft.editing&&<small>بعد استبعاد التحويل الأصلي</small>}</span><strong><bdi>{money(transferAvailable)}</bdi> <small>EGP</small></strong></div>}
     <p className={styles.hint}>{transferFinancialUnchanged?'تعديل الملاحظة أو المرجع لا يغيّر أي رصيد.':'يُحفظ التحويل إذا ظل رصيد المصدر كافيًا للحركات المسجّلة بعد هذا التاريخ أيضًا.'}</p>
     {!transferConflict&&!transferFinancialUnchanged&&transferAmountValid&&transferCents!==null&&transferCents>transferAvailable&&<p className={styles.transferValidation} role="alert">المبلغ أكبر من الرصيد المتاح بتاريخ التحويل.</p>}
     <label>ملاحظة <small>اختياري</small><textarea rows={2} maxLength={500} value={transferDraft.note} onChange={event=>setTransferDraft({...transferDraft,note:event.target.value})} placeholder="مثال: سحب مبلغ نقدي من InstaPay"/></label>
     <label>المرجع <small>اختياري</small><input maxLength={200} value={transferDraft.reference} onChange={event=>setTransferDraft({...transferDraft,reference:event.target.value})} placeholder="رقم المرجع أو إيصال التحويل"/></label>
    </fieldset>
    {!transferConflict&&transferFrom&&transferTo&&<section className={styles.transferPreview} aria-label="معاينة الأرصدة بعد التحويل" aria-live="polite"><div className={styles.transferPreviewHeading}><span>{transferDraft.editing?'الأرصدة الشهرية بعد التعديل':'الأرصدة الشهرية بعد التحويل'}</span><small>{monthTitle(month)}</small></div><div className={styles.transferPreviewGrid}>{transferPreview.map(({balance,delta})=><article key={balance.methodId}><span>{balance.methodName}</span><div><small>الحالي</small><bdi>{money(balance.closingCents)}</bdi></div><div className={delta>0?styles.income:delta<0?styles.expense:''}><small>صافي التغيير</small><bdi>{transferAmountValid?(delta>0?'+':delta<0?'−':'')+money(Math.abs(delta)):'—'}</bdi></div><strong><small>بعد</small><bdi>{transferAmountValid?money(balance.closingCents+delta):'—'}</bdi></strong></article>)}</div><footer><span>إجمالي الخزنة ثابت</span><strong><bdi>{money(state.closingCents)}</bdi> <small>EGP</small></strong></footer></section>}
    <footer><button type="button" disabled={busy} onClick={()=>{setTransferDraft(null);setError('');}}>رجوع</button><button className={styles.primary} disabled={busy||!transferValid}>{transferDraft.editing?<Pencil size={16}/>:<ArrowLeftRight size={16}/>}{busy?'جاري الحفظ…':transferDraft.editing?'حفظ التعديل':'تسجيل التحويل'}</button></footer>
   </form>
  </Dialog>}
  {deleteTransfer&&state&&<Dialog title="حذف التحويل الداخلي" onClose={()=>{if(!busy){setDeleteTransfer(null);setError('');}}}>
   <form className={styles.form+' '+styles.transferForm} onSubmit={async event=>{
    event.preventDefault();if(deleteTransfer.conflict)return;
    if(await send({action:'deleteTransfer',id:deleteTransfer.transfer.id,expectedRevision:deleteTransfer.transfer.revision??0},deleteTransfer.version)){setDeleteTransfer(null);showToast('نُقل التحويل إلى سلة المحذوفات وتم تحديث الأرصدة. يمكنك استرجاعه خلال 7 أيام.');}
   }}>
    {feedback}
    {deleteTransfer.conflict&&<div className={styles.transferConflict} role="alert"><strong>تغيّرت بيانات التحويل</strong><p>حمّل النسخة الحالية وراجع المبلغ والاتجاه قبل الحذف.</p><button type="button" disabled={busy} onClick={()=>void reloadTransferOriginal('delete')}><RefreshCw size={15}/>تحميل النسخة الحالية للمراجعة</button></div>}
    <div className={styles.cancelTransferSummary}><span><Trash2 size={21}/></span><div><strong><bdi>{money(deleteTransfer.transfer.amountCents)}</bdi> EGP</strong><p>من {deleteTransfer.transfer.fromMethodName} إلى {deleteTransfer.transfer.toMethodName} · <bdi>{deleteTransfer.transfer.date}</bdi></p></div></div>
    {deleteTransfer.transfer.note&&<p className={styles.transferDeleteNote}>{deleteTransfer.transfer.note}</p>}
    <p>{deleteTransfer.transfer.cancelledAt?'هذا التحويل ملغى بالفعل؛ حذفه لا يغيّر الأرصدة.':'سيُزال التحويل من السجل ويُعكس أثره على رصيدي المصدر والوجهة. إجمالي الخزنة لن يتغيّر.'}</p>
    <div className={styles.transferTrashNotice}><Trash2 size={18}/><span>يمكن استرجاع التحويل من <strong>سلة المحذوفات</strong> خلال <strong>7 أيام</strong>، ثم يُحذف نهائيًا تلقائيًا.</span></div>
    <footer><button type="button" disabled={busy} onClick={()=>{setDeleteTransfer(null);setError('');}}>رجوع</button><button className={styles.cancelTransferConfirm} disabled={busy||deleteTransfer.conflict}><Trash2 size={15}/>{busy?'جاري الحذف…':'نقل إلى سلة المحذوفات'}</button></footer>
   </form>
  </Dialog>}
  {cancelTransfer&&state&&<Dialog title="إلغاء التحويل الداخلي" onClose={()=>{if(!busy){setCancelTransfer(null);setError('');}}}>
   <form className={`${styles.form} ${styles.transferForm}`} onSubmit={async event=>{
    event.preventDefault();if(cancelTransfer.conflict)return;if(!cancelTransfer.reason.trim()){setError('اكتب سبب إلغاء التحويل.');return;}
    if(await send({action:'cancelTransfer',id:cancelTransfer.transfer.id,expectedRevision:cancelTransfer.transfer.revision??0,reason:cancelTransfer.reason})){setCancelTransfer(null);showToast('تم إلغاء التحويل وعكس أثره على الأرصدة مع الاحتفاظ به في السجل.');}
   }}>
    {feedback}
    {cancelTransfer.conflict&&<div className={styles.transferConflict} role="alert"><strong>تغيّر التحويل منذ فتح النافذة</strong><p>أغلق النافذة وافتح إلغاء التحويل من السجل مرة أخرى لمراجعة بياناته الحالية.</p></div>}
    <div className={styles.cancelTransferSummary}><span><Ban size={21}/></span><div><strong><bdi>{money(cancelTransfer.transfer.amountCents)}</bdi> EGP</strong><p>من {cancelTransfer.transfer.fromMethodName} إلى {cancelTransfer.transfer.toMethodName} · <bdi>{cancelTransfer.transfer.date}</bdi></p></div></div>
    <p>إلغاء التحويل يعيد المبلغ إلى رصيد المصدر، ويحتفظ بالتحويل وسبب الإلغاء في السجل.</p>
    <label>سبب الإلغاء<textarea autoFocus required rows={3} maxLength={500} disabled={busy} value={cancelTransfer.reason} onChange={event=>setCancelTransfer({...cancelTransfer,reason:event.target.value})} placeholder="مثال: تم اختيار طريقة دفع غير صحيحة"/></label>
    <footer><button type="button" disabled={busy} onClick={()=>{setCancelTransfer(null);setError('');}}>رجوع</button><button className={styles.cancelTransferConfirm} disabled={busy||cancelTransfer.conflict||!cancelTransfer.reason.trim()}><Ban size={15}/>{busy?'جاري الإلغاء…':'تأكيد إلغاء التحويل'}</button></footer>
   </form>
  </Dialog>}
  {opening!==null&&state&&<Dialog title="رصيد أول الشهر حسب طريقة الدفع" onClose={()=>{if(!busy){setOpening(null);setError('');}}}>
   <form className={styles.form} onSubmit={async event=>{
    event.preventDefault();if(!openingValid||openingTotal===null){setError('اكتب أرصدة صحيحة، بحد أقصى رقمين بعد العلامة العشرية.');return;}
    const balances=opening.map((row,index)=>({methodId:row.methodId,amountCents:openingValues[index]!}));
    if(await send({action:'opening',amountCents:openingTotal,balances})){setOpening(null);showToast('تم حفظ أرصدة طرق الدفع وتحديث إجمالي الخزنة.');}
   }}>
    {feedback}<p>حدد رصيد بداية {monthTitle(month)} لكل طريقة دفع بالجنيه المصري. الإجمالي يتحسب تلقائيًا، وأي خانة فاضية تُحسب صفر.</p>
    <fieldset className={styles.openingFields} disabled={busy}>{opening.map((row,index)=><label key={row.methodId??'unallocated'} className={row.methodId===null?styles.unallocatedField:''}><span><strong>{row.name}</strong><small>{row.methodId===null?'رصيد قديم؛ وزّعه أو احتفظ به هنا':'الرصيد الافتتاحي · EGP'}</small></span><input autoFocus={index===0} type="text" inputMode="decimal" dir="ltr" maxLength={20} value={row.amount} aria-label={'الرصيد الافتتاحي '+row.name} aria-invalid={openingValues[index]===null} placeholder="0.00" onChange={event=>setOpening(current=>current?.map((item,position)=>position===index?{...item,amount:event.target.value}:item)||null)}/></label>)}</fieldset>
    <div className={styles.openingTotal} role="status" aria-live="polite"><span>إجمالي رصيد أول الشهر</span><strong><bdi>{openingValid&&openingTotal!==null?money(openingTotal):'—'}</bdi><small>EGP</small></strong></div>
    {!openingValid&&<p className={styles.openingValidation}>راجع الأرصدة: استخدم أرقامًا صحيحة أو رقمين عشريين، والإجمالي لا يزيد عن مليار جنيه بالقيمة المطلقة.</p>}
    {state.previousBalances!==null&&state.previousClosingCents!==null&&<button type="button" className={styles.carry} disabled={busy} onClick={()=>{setOpening(openingFromBalances(state.methods,state.previousBalances!,true));setError('');}}><RefreshCw size={16}/><span>ترحيل أرصدة نهاية {monthTitle(state.previousMonth)} حسب طريقة الدفع<br/><small>الإجمالي: <bdi>{money(state.previousClosingCents)}</bdi> EGP</small></span></button>}
    <footer><button type="button" disabled={busy} onClick={()=>setOpening(null)}>إلغاء</button><button className={styles.primary} disabled={busy||!openingValid}>{busy?'جاري الحفظ…':'حفظ الأرصدة'}</button></footer>
   </form>
  </Dialog>}
  {draft&&state&&<Dialog title={draft.editing?'تعديل حركة':draft.kind==='income'?'إضافة إيراد':'إضافة مصروف'} onClose={()=>{if(!busy){setDraft(null);setError('');}}}>
   <form className={styles.form} onSubmit={async event=>{
    event.preventDefault();
    if(!draftAmountValid||draftMagnitude===null){setError('أدخل مبلغًا أكبر من صفر، بحد أقصى رقمين بعد العلامة العشرية ومليار جنيه. اختَر موجب أو سالب من الزرار بجانب المبلغ.');return;}
    const amountCents=draftMagnitude*draft.amountSign;
    if(await send({...draft,action:'save',categoryId:Number(draft.categoryId),subcategoryId:Number(draft.subcategoryId),methodId:Number(draft.methodId),amountCents,clientId:Number(draft.clientId)||null,workOrderId:Number(draft.workOrderId)||null})){setDraft(null);showToast('تم حفظ الحركة وتحديث الرصيد.');}
   }}>
    {feedback}
    <div className={styles.toggle}>
     <button type="button" className={draft.kind==='income'?styles.selected:''} disabled={busy} onClick={()=>setDraft({...draft,kind:'income',categoryId:'',subcategoryId:''})}><ArrowDownLeft size={17}/>إيراد</button>
     <button type="button" className={draft.kind==='expense'?styles.selected:''} disabled={busy} onClick={()=>setDraft({...draft,kind:'expense',categoryId:'',subcategoryId:''})}><ArrowUpRight size={17}/>مصروف</button>
    </div>
    <div className={styles.formGrid}>
     <label>التاريخ<input type="date" required min={month+'-01'} max={lastDay(month)} value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label>
     <div className={styles.amountField}>
      <label htmlFor={amountId}>المبلغ · EGP</label>
      <div className={styles.amountControl}>
       <input id={amountId} autoFocus required type="text" inputMode="decimal" dir="ltr" maxLength={20} placeholder="0.00" disabled={busy} value={draft.amount} aria-invalid={Boolean(draft.amount)&&!draftAmountValid} aria-describedby={amountId+'-hint'} onChange={e=>changeAmount(e.target.value)}/>
       <div className={styles.amountSigns} role="group" aria-label={draft.kind==='income'?'إشارة مبلغ الإيراد':'إشارة مبلغ المصروف'}>
        <button type="button" className={draft.amountSign===1?styles.signPositive:''} aria-pressed={draft.amountSign===1} disabled={busy} onClick={()=>setDraft({...draft,amountSign:1})}><span aria-hidden="true">+</span>موجب</button>
        <button type="button" className={draft.amountSign===-1?styles.signNegative:''} aria-pressed={draft.amountSign===-1} disabled={busy} onClick={()=>setDraft({...draft,amountSign:-1})}><span aria-hidden="true">−</span>سالب</button>
       </div>
      </div>
      <p id={amountId+'-hint'} className={styles.amountHint+' '+((draft.kind==='income'?draft.amountSign:-draft.amountSign)<0?styles.negativeHint:styles.positiveHint)} aria-live="polite">{draft.kind==='income'?(draft.amountSign===-1?'القيمة السالبة تخصم من الإيرادات ورصيد الخزنة.':'القيمة الموجبة تُضاف للإيرادات ورصيد الخزنة.'):(draft.amountSign===-1?'المصروف السالب يقلّل المصروفات ويزيد رصيد الخزنة.':'المصروف الموجب يُضاف للمصروفات ويخصم من رصيد الخزنة.')}</p>
     </div>
     <OptionField key={'category-'+draft.kind} label="التصنيف الرئيسي" addLabel="رئيسي جديد" value={draft.categoryId} options={state.categories.filter(c=>c.kind===draft.kind)} busy={busy} onChange={value=>setDraft({...draft,categoryId:value,subcategoryId:''})} onAdd={name=>addOption(name,draft.kind)}/>
     <OptionField key={'subcategory-'+draft.kind+'-'+draft.categoryId} label="التصنيف الفرعي" addLabel="فرعي جديد" value={draft.subcategoryId} options={state.subcategories.filter(c=>String(c.categoryId)===draft.categoryId)} busy={busy} disabled={!draft.categoryId} onChange={value=>setDraft({...draft,subcategoryId:value})} onAdd={name=>addOption(name,draft.kind,Number(draft.categoryId))}/>
     <OptionField label="طريقة الدفع" addLabel="طريقة دفع جديدة" value={draft.methodId} options={state.methods} busy={busy} onChange={value=>setDraft({...draft,methodId:value})} onAdd={name=>addOption(name,'method')}/>
     <label className={styles.wide}>البيان<input required maxLength={500} placeholder="مثال: دفعة تصوير منتجات / إيجار لوكيشن" value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/></label>
     <label>العميل <small>اختياري</small><select value={draft.clientId} onChange={e=>setDraft({...draft,clientId:e.target.value,workOrderId:''})}><option value="">بدون ربط بعميل</option>{state.clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
     {draft.kind==='income'&&draft.clientId&&<label className={styles.receiptOption}><input type="checkbox" checked={draft.postToClientAccount} onChange={e=>setDraft({...draft,postToClientAccount:e.target.checked})}/><span>{draft.amountSign===-1?'إيراد مرتد في حساب العميل':'سداد في حساب العميل'}<small>{draft.amountSign===-1?'يظهر الإيراد المرتد بالسالب في Credit، فيُخصم من إجمالي سداد العميل.':'يُضاف إلى Credit تلقائيًا، مرة واحدة فقط.'}</small></span></label>}
     <label>أمر الشغل <small>اختياري</small><select value={draft.workOrderId} onChange={e=>{const w=state.orders.find(o=>String(o.id)===e.target.value);setDraft({...draft,workOrderId:e.target.value,clientId:w?String(w.clientId):draft.clientId});}}><option value="">بدون ربط بأمر شغل</option>{state.orders.filter(o=>!draft.clientId||String(o.clientId)===draft.clientId).map(o=><option key={o.id} value={o.id}>WO-{String(o.id).padStart(4,'0')} · {o.name}</option>)}</select></label>
     <label>اسم الطرف / المستفيد<input maxLength={200} value={draft.party} onChange={e=>setDraft({...draft,party:e.target.value})} placeholder="لو الحركة مش مرتبطة بعميل"/></label>
     <label>رقم التحويل / المرجع<input maxLength={200} value={draft.reference} onChange={e=>setDraft({...draft,reference:e.target.value})} placeholder="اختياري"/></label>
    </div>
    <footer><button type="button" disabled={busy} onClick={()=>setDraft(null)}>إلغاء</button><button className={styles.primary} disabled={busy}>{busy?'جاري الحفظ…':'حفظ الحركة'}</button></footer>
   </form>
  </Dialog>}
 </div>;
}
