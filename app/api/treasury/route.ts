import { z } from 'zod';
import { getSession,requirePermission } from '../../lib/auth-server';
import { database } from '../../lib/database';
import { ensureTreasury,treasuryState } from '../../lib/treasury';
import { createTreasuryTransfer,cancelTreasuryTransfer,editTreasuryTransfer,deleteTreasuryTransfer,TreasuryTransferError } from '../../lib/treasury-transfers';
import { ClientLedgerError } from '../../lib/client-ledger';
import { treasuryLedgerSource,treasuryLedgerEditGuards,treasuryLedgerDescriptionStatement } from '../../lib/client-ledger-treasury';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const monthSchema=z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const dateSchema=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T12:00:00Z');return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===v;},'اختر تاريخًا صحيحًا.');
const cents=z.number().int().min(-100_000_000_000).max(100_000_000_000);
const base={month:monthSchema,version:z.number().int().nonnegative()};
const ledgerSourceSchema=z.object({transactionId:z.number().int().positive(),clientId:z.number().int().positive(),descriptionVersion:z.string().length(64),description:z.string().trim().min(1).max(2000).nullable(),category:z.string().trim().min(1).max(200).nullable().optional()});
const schema=z.discriminatedUnion('action',[
 z.object({action:z.literal('opening'),...base,amountCents:cents,balances:z.array(z.object({methodId:z.number().int().positive().nullable(),amountCents:cents})).max(1000).optional()}),
 z.object({action:z.literal('save'),...base,id:z.string().uuid(),editing:z.boolean(),date:dateSchema,kind:z.enum(['income','expense']),categoryId:z.number().int().positive(),subcategoryId:z.number().int().positive('اختر التصنيف الفرعي.').optional(),methodId:z.number().int().positive(),amountCents:cents.refine(v=>v!==0,'أدخل مبلغًا غير صفر.'),description:z.string().trim().min(1).max(500),party:z.string().trim().max(200).default(''),reference:z.string().trim().max(200).default(''),clientId:z.number().int().positive().nullable(),workOrderId:z.number().int().positive().nullable(),postToClientAccount:z.boolean().optional(),destinationVersion:z.number().int().nonnegative().optional(),ledgerSource:ledgerSourceSchema.optional()}),
 z.object({action:z.literal('delete'),...base,id:z.string().uuid()}),
 z.object({action:z.literal('category'),month:monthSchema,kind:z.enum(['income','expense']),name:z.string().trim().min(1).max(80)}),
 z.object({action:z.literal('subcategory'),month:monthSchema,kind:z.enum(['income','expense']),categoryId:z.number().int().positive(),name:z.string().trim().min(1).max(80)}),
 z.object({action:z.literal('method'),month:monthSchema,name:z.string().trim().min(1).max(80)}),
 z.object({action:z.literal('transfer'),...base,id:z.string().uuid(),date:dateSchema,fromMethodId:z.number().int().positive(),toMethodId:z.number().int().positive(),amountCents:cents.refine(value=>value>0,'أدخل مبلغ تحويل أكبر من صفر.'),note:z.string().trim().max(500).default(''),reference:z.string().trim().max(200).default('')}),
 z.object({action:z.literal('cancelTransfer'),...base,id:z.string().uuid(),reason:z.string().trim().min(1,'اكتب سبب إلغاء التحويل.').max(500),expectedRevision:z.number().int().nonnegative().optional()}),
 z.object({action:z.literal('editTransfer'),...base,id:z.string().uuid(),expectedRevision:z.number().int().nonnegative(),date:dateSchema,fromMethodId:z.number().int().positive(),toMethodId:z.number().int().positive(),amountCents:cents.refine(value=>value>0,'أدخل مبلغ تحويل أكبر من صفر.'),note:z.string().trim().max(500).default(''),reference:z.string().trim().max(200).default('')}),
 z.object({action:z.literal('deleteTransfer'),...base,id:z.string().uuid(),expectedRevision:z.number().int().nonnegative()}),
]);
function errorResponse(e:unknown) {if(e instanceof z.ZodError)return Response.json({error:e.issues[0].message},{status:400});if(e instanceof TreasuryTransferError || e instanceof ClientLedgerError)return Response.json({error:e.message},{status:e.status});if(String(e).includes('treasury_changed'))return Response.json({error:'الحركات اتغيرت أثناء التعديل. تم تحديث البيانات؛ راجعها وحاول مرة أخرى.'},{status:409});console.error('Treasury request failed',e);return Response.json({error:'تعذر حفظ حركة الخزنة. حاول مرة أخرى.'},{status:500});}
async function access(request:Request) {const denied=await requirePermission(request,'finance');if(denied)return denied;const s=await getSession(request);if(!s||s.clientId!==null)return Response.json({error:'Access denied'},{status:403});return null;}
export async function GET(request:Request) {const denied=await access(request);if(denied)return denied;try{return Response.json(await treasuryState(monthSchema.parse(new URL(request.url).searchParams.get('month'))));}catch(e){return errorResponse(e);}}
export async function POST(request:Request) {
 const denied=await access(request);if(denied)return denied;
 const session=(await getSession(request))!;
 if(session.preview)return Response.json({error:'Account view is read-only.'},{status:403});
 const origin=request.headers.get('origin');
 if(origin&&origin!==new URL(request.url).origin)return Response.json({error:'Invalid request origin.'},{status:403});
 try {
  const p=schema.parse(await request.json());await ensureTreasury();
  if(p.action==='transfer')await createTreasuryTransfer(p,session);
  else if(p.action==='cancelTransfer')await cancelTreasuryTransfer(p,session);
  else if(p.action==='editTransfer')await editTreasuryTransfer(p,session);
  else if(p.action==='deleteTransfer')await deleteTreasuryTransfer(p,session);
  else if(p.action==='category')await database.prepare('INSERT OR IGNORE INTO treasury_categories(kind,name) VALUES (?,?)').bind(p.kind,p.name).run();
  else if(p.action==='subcategory'){
   if(!await database.prepare('SELECT id FROM treasury_categories WHERE id=? AND kind=?').bind(p.categoryId,p.kind).first())return Response.json({error:'اختر التصنيف الرئيسي الصحيح أولًا.'},{status:400});
   await database.prepare('INSERT OR IGNORE INTO treasury_subcategories(category_id,name) VALUES (?,?)').bind(p.categoryId,p.name).run();
  }
  else if(p.action==='method')await database.prepare('INSERT OR IGNORE INTO treasury_methods(name) VALUES (?)').bind(p.name).run();
  else {
   const destinationMonth=p.action==='save'?p.date.slice(0,7):p.month;
   const movingMonth=destinationMonth!==p.month;
   let ledgerSource:Awaited<ReturnType<typeof treasuryLedgerSource>>|undefined;
   if(p.action==='opening') {
    if(p.balances!==undefined) {
     if(new Set(p.balances.map(balance=>balance.methodId)).size!==p.balances.length)return Response.json({error:'كل طريقة دفع تظهر مرة واحدة فقط في توزيع الرصيد.'},{status:400});
     const total=p.balances.reduce((sum,balance)=>sum+balance.amountCents,0);
     if(!Number.isSafeInteger(total)||total!==p.amountCents)return Response.json({error:'مجموع أرصدة طرق الدفع لازم يساوي الرصيد الافتتاحي بالضبط.'},{status:400});
     const methods=new Set((await database.prepare('SELECT id FROM treasury_methods').all<{id:number}>()).results.map(method=>method.id));
     if(p.balances.some(balance=>balance.methodId!==null&&!methods.has(balance.methodId)))return Response.json({error:'اختر طرق دفع موجودة في الخزنة.'},{status:400});
    } else {
     const existing=await database.prepare('SELECT opening_cents,version,(SELECT COUNT(*) FROM treasury_opening_balances b WHERE b.month=treasury_months.month) AS allocated FROM treasury_months WHERE month=?').bind(p.month).first<{opening_cents:number;version:number;allocated:number}>();
     if(existing&&existing.version===p.version&&existing.allocated>0&&existing.opening_cents!==p.amountCents)return Response.json({error:'الرصيد موزع بالفعل على طرق الدفع. عدّل التوزيع مع الرصيد حتى لا يتغير بدون قصد.'},{status:400});
    }
   }
   if(p.action==='save') {
    if(movingMonth && (!p.editing || p.destinationVersion===undefined))return Response.json({error:'لنقل الحركة لشهر آخر، حمّل رصيد الشهر الجديد وراجعه قبل الحفظ.'},{status:400});
    if(movingMonth && !await database.prepare('SELECT 1 FROM treasury_months WHERE month=? AND opening_set=1').bind(destinationMonth).first())return Response.json({error:'سجّل الرصيد الافتتاحي للشهر الجديد في الخزنة قبل نقل الحركة إليه.'},{status:400});
    if(p.ledgerSource) {
     if(!p.editing)return Response.json({error:'تعديل حركة كشف الحساب يتطلب حركة خزنة موجودة.'},{status:400});
     ledgerSource=await treasuryLedgerSource(p.ledgerSource.transactionId,p.ledgerSource.clientId);
     if(ledgerSource.original.id!==p.id || ledgerSource.original.month!==p.month)return Response.json({error:'مصدر الحركة اتغير. حدّث كشف الحساب وافتح التعديل مرة أخرى.'},{status:409});
     if(ledgerSource.descriptionVersion!==p.ledgerSource.descriptionVersion)return Response.json({error:'الحركة أو اسمها اتغير أثناء التعديل. حدّث البيانات قبل الحفظ.'},{status:409});
    }
    if(!await database.prepare('SELECT id FROM treasury_categories WHERE id=? AND kind=?').bind(p.categoryId,p.kind).first()||!await database.prepare('SELECT id FROM treasury_methods WHERE id=?').bind(p.methodId).first())return Response.json({error:'اختر تصنيفًا وطريقة دفع صحيحين.'},{status:400});
    if(!p.subcategoryId||!await database.prepare('SELECT id FROM treasury_subcategories WHERE id=? AND category_id=?').bind(p.subcategoryId,p.categoryId).first())return Response.json({error:'اختر تصنيفًا فرعيًا تابعًا للتصنيف الرئيسي. لو الصفحة قديمة اعمل تحديث.'},{status:400});
    if(p.clientId&&!await database.prepare('SELECT id FROM clients WHERE id=?').bind(p.clientId).first())return Response.json({error:'العميل غير موجود.'},{status:400});
    if(p.workOrderId&&!await database.prepare('SELECT id FROM production_work_orders WHERE id=? AND client_id=?').bind(p.workOrderId,p.clientId).first())return Response.json({error:'أمر الشغل لازم يكون تابعًا للعميل المختار.'},{status:400});
   }
   const statements=[database.prepare('INSERT OR IGNORE INTO treasury_months(month) VALUES (?)').bind(p.month),database.prepare(`INSERT INTO treasury_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? ${p.action==='opening'?'':'AND opening_set=1'}) THEN 1 ELSE 0 END`).bind(p.month,p.version)];
   if(p.action==='save' && movingMonth)statements.push(database.prepare('INSERT INTO treasury_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1) THEN 1 ELSE 0 END').bind(destinationMonth,p.destinationVersion));
   if(ledgerSource)statements.push(...treasuryLedgerEditGuards(ledgerSource));
   if(p.action==='opening'){
    if(p.balances===undefined)statements.push(database.prepare('INSERT INTO treasury_guard(value) SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM treasury_opening_balances WHERE month=?) OR EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND opening_cents=?) THEN 1 ELSE 0 END').bind(p.month,p.month,p.amountCents));
    statements.push(database.prepare('UPDATE treasury_months SET opening_cents=?,opening_set=1 WHERE month=?').bind(p.amountCents,p.month));
    if(p.balances!==undefined){
     statements.push(database.prepare('DELETE FROM treasury_opening_balances WHERE month=?').bind(p.month));
     for(const balance of p.balances)if(balance.methodId!==null){
      statements.push(database.prepare('INSERT INTO treasury_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM treasury_methods WHERE id=?) THEN 1 ELSE 0 END').bind(balance.methodId));
      statements.push(database.prepare('INSERT INTO treasury_opening_balances(month,method_id,amount_cents) VALUES (?,?,?)').bind(p.month,balance.methodId,balance.amountCents));
     }
    }
   }
   else if(p.action==='delete'){
    statements.push(database.prepare('INSERT INTO treasury_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM treasury_entries WHERE id=? AND month=?) THEN 1 ELSE 0 END').bind(p.id,p.month));
    statements.push(database.prepare('DELETE FROM treasury_entries WHERE id=? AND month=?').bind(p.id,p.month));
   } else {
    if(p.editing) {
     statements.push(database.prepare('INSERT INTO treasury_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM treasury_entries WHERE id=? AND month=?) THEN 1 ELSE 0 END').bind(p.id,p.month));
     statements.push(database.prepare(`UPDATE treasury_entries SET month=?,date=?,kind=?,category_id=?,subcategory_id=?,method_id=?,amount_cents=?,income_sign=?,expense_sign=?,description=?,party=?,reference=?,client_id=?,work_order_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND month=?`).bind(destinationMonth,p.date,p.kind,p.categoryId,p.subcategoryId,p.methodId,Math.abs(p.amountCents),p.kind==='income'&&p.amountCents<0?-1:1,p.kind==='expense'&&p.amountCents<0?-1:1,p.description,p.party,p.reference,p.clientId,p.workOrderId,p.id,p.month));
    } else statements.push(database.prepare(`INSERT INTO treasury_entries(id,month,date,kind,category_id,subcategory_id,method_id,amount_cents,income_sign,expense_sign,description,party,reference,client_id,work_order_id,author) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(p.id,p.month,p.date,p.kind,p.categoryId,p.subcategoryId,p.methodId,Math.abs(p.amountCents),p.kind==='income'&&p.amountCents<0?-1:1,p.kind==='expense'&&p.amountCents<0?-1:1,p.description,p.party,p.reference,p.clientId,p.workOrderId,session.displayName||session.username));
   }
   if(p.action==='save') {
    // New client receipts are posted once; existing historical cashbook entries stay unchanged
    // unless the user explicitly enables the link. Both sides share this write transaction.
    if(p.postToClientAccount!==undefined || !p.editing) {
      const linked=p.kind==='income'&&p.clientId!==null&&(p.postToClientAccount ?? true);
      statements.push(database.prepare('UPDATE treasury_entries SET ledger_linked=? WHERE id=? AND month=?').bind(linked?1:0,p.id,destinationMonth));
    } else statements.push(database.prepare("UPDATE treasury_entries SET ledger_linked=0 WHERE id=? AND (kind<>'income' OR client_id IS NULL)").bind(p.id));
    statements.push(database.prepare(`INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,payment_method,reference,notes,source_key,created_by)
      SELECT e.client_id,CASE WHEN e.income_sign<0 THEN 'refund' ELSE 'payment' END,e.amount_cents/100.0,'EGP',e.date,m.name,e.reference,e.description,?,?
      FROM treasury_entries e JOIN treasury_methods m ON m.id=e.method_id WHERE e.id=? AND e.ledger_linked=1
      ON CONFLICT(source_key) WHERE source_key<>'' DO UPDATE SET client_id=excluded.client_id,type=excluded.type,amount=excluded.amount,ledger_sign=1,transaction_date=excluded.transaction_date,payment_method=excluded.payment_method,reference=excluded.reference,notes=excluded.notes,updated_at=CURRENT_TIMESTAMP`).bind('treasury-payment:'+p.id,session.userId,p.id));
    statements.push(database.prepare('DELETE FROM client_financial_transactions WHERE source_key=? AND NOT EXISTS(SELECT 1 FROM treasury_entries WHERE id=? AND ledger_linked=1)').bind('treasury-payment:'+p.id,p.id));
    if(p.ledgerSource)statements.push(treasuryLedgerDescriptionStatement(p.id,p.ledgerSource.description,p.ledgerSource.category===undefined?(ledgerSource?.category??null):p.ledgerSource.category));
   } else if(p.action==='delete') statements.push(database.prepare('DELETE FROM client_financial_transactions WHERE source_key=?').bind('treasury-payment:'+p.id));
   if(movingMonth)statements.push(database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=?').bind(destinationMonth));
   statements.push(database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=?').bind(p.month),database.prepare('DELETE FROM treasury_guard'));
   await database.batch(statements);
  }
  return Response.json(await treasuryState(p.month));
 }catch(e){return errorResponse(e);}
}
