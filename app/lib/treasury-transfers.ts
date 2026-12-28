import { database, type DatabaseStatement } from './database';

export class TreasuryTransferError extends Error {
  constructor(message:string,readonly status=400){super(message);}
}
export type TreasuryTransferInput={id:string;month:string;version:number;date:string;fromMethodId:number;toMethodId:number;amountCents:number;note:string;reference:string};
export type TreasuryCancelTransferInput={id:string;month:string;version:number;reason:string};
type Actor={userId:number;displayName:string;username:string};
type TransferRow={id:string;month:string;date:string;from_method_id:number;to_method_id:number;amount_cents:number;note:string;reference:string;cancelled_at:string|null;cancellation_reason:string};

export async function ensureTreasuryTransfers() {
  await database.batch([
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_transfers(
      id TEXT PRIMARY KEY,month TEXT NOT NULL REFERENCES treasury_months(month),date TEXT NOT NULL,
      from_method_id INTEGER NOT NULL REFERENCES treasury_methods(id),to_method_id INTEGER NOT NULL REFERENCES treasury_methods(id),
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0 AND amount_cents<=100000000000),
      note TEXT NOT NULL DEFAULT '',reference TEXT NOT NULL DEFAULT '',author TEXT NOT NULL,created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,cancelled_at TEXT,cancelled_by TEXT NOT NULL DEFAULT '',cancelled_by_user_id INTEGER,
      cancellation_reason TEXT NOT NULL DEFAULT '',CHECK(from_method_id<>to_method_id),CHECK(substr(date,1,7)=month))`),
    database.prepare('CREATE INDEX IF NOT EXISTS treasury_transfers_month_date ON treasury_transfers(month,date,created_at,id)'),
    database.prepare('CREATE TABLE IF NOT EXISTS treasury_transfer_guard(value INTEGER CONSTRAINT treasury_transfer_funds CHECK(value=1))'),
  ]);
}

export const treasuryTransfersSelect=`SELECT t.id,t.month,t.date,t.from_method_id AS fromMethodId,f.name AS fromMethodName,
  t.to_method_id AS toMethodId,m.name AS toMethodName,t.amount_cents AS amountCents,t.note,t.reference,t.author,t.created_at AS createdAt,
  t.cancelled_at AS cancelledAt,t.cancelled_by AS cancelledBy,t.cancellation_reason AS cancellationReason
  FROM treasury_transfers t JOIN treasury_methods f ON f.id=t.from_method_id JOIN treasury_methods m ON m.id=t.to_method_id`;

// Funds must exist on the selected day and remain available for later recorded movements.
// Same-day events are aggregated because the cashbook records dates, not transaction times.
const availableFundsSql=`WITH context(month,method_id,at_date) AS (VALUES(?,?,?)),
  opening AS (SELECT COALESCE(SUM(b.amount_cents),0) AS amount FROM treasury_opening_balances b,context x WHERE b.month=x.month AND b.method_id=x.method_id),
  movements(date,delta) AS (
    SELECT e.date,(CASE WHEN e.kind='income' THEN 1 ELSE -1 END)*e.amount_cents*e.income_sign*e.expense_sign
      FROM treasury_entries e,context x WHERE e.month=x.month AND e.method_id=x.method_id
    UNION ALL SELECT t.date,(CASE WHEN t.to_method_id=x.method_id THEN t.amount_cents ELSE 0 END)-(CASE WHEN t.from_method_id=x.method_id THEN t.amount_cents ELSE 0 END)
      FROM treasury_transfers t,context x WHERE t.month=x.month AND t.cancelled_at IS NULL AND (t.from_method_id=x.method_id OR t.to_method_id=x.method_id)
  ),daily AS (SELECT date,SUM(delta) AS delta FROM movements GROUP BY date),
  running AS (SELECT date,(SELECT amount FROM opening)+SUM(delta) OVER(ORDER BY date ROWS UNBOUNDED PRECEDING) AS balance FROM daily),
  available AS (SELECT (SELECT amount FROM opening)+COALESCE((SELECT SUM(delta) FROM movements WHERE date<=x.at_date),0) AS balance FROM context x
    UNION ALL SELECT r.balance FROM running r,context x WHERE r.date>x.at_date)
  SELECT MIN(balance) FROM available`;

const identicalTransfer='id=? AND month=? AND date=? AND from_method_id=? AND to_method_id=? AND amount_cents=? AND note=? AND reference=?';
const transferArgs=(p:TreasuryTransferInput)=>[p.id,p.month,p.date,p.fromMethodId,p.toMethodId,p.amountCents,p.note,p.reference];
const guard=(condition:string,...args:unknown[])=>database.prepare(`INSERT INTO treasury_guard(value) SELECT CASE WHEN ${condition} THEN 1 ELSE 0 END`).bind(...args);
async function write(statements:DatabaseStatement[],cancellation=false) {
  try {await database.batch([...statements,database.prepare('DELETE FROM treasury_transfer_guard'),database.prepare('DELETE FROM treasury_guard')]);}
  catch(error){
    if(String(error).includes('treasury_transfer_funds'))throw new TreasuryTransferError(cancellation
      ? 'لا يمكن إلغاء التحويل لأن رصيد الجهة المستلمة لا يكفي لعكس المبلغ. راجع الحركات والتحويلات اللاحقة أولًا.'
      : 'رصيد الجهة المحوّل منها لا يكفي في تاريخ التحويل أو بعد الحركات المسجلة لاحقًا. لا يمكن استخدام إيراد بتاريخ لاحق لتمويل التحويل.');
    throw error;
  }
}
async function requireOpening(month:string) {
  if(!await database.prepare('SELECT 1 FROM treasury_months WHERE month=? AND opening_set=1').bind(month).first())throw new TreasuryTransferError('حدد الرصيد الافتتاحي وتوزيعه على طرق الدفع قبل التحويل.');
}

export async function createTreasuryTransfer(p:TreasuryTransferInput,actor:Actor) {
  if(!p.date.startsWith(p.month+'-'))throw new TreasuryTransferError('تاريخ التحويل لازم يكون داخل الشهر المختار.');
  if(p.fromMethodId===p.toMethodId)throw new TreasuryTransferError('اختر جهتين مختلفتين للتحويل.');
  const previous=await database.prepare('SELECT * FROM treasury_transfers WHERE id=?').bind(p.id).first<TransferRow>();
  if(previous){
    if(!await database.prepare(`SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer}`).bind(...transferArgs(p)).first())throw new TreasuryTransferError('رقم التحويل مستخدم بالفعل لحركة مختلفة. حدّث الصفحة قبل المحاولة.',409);
    return;
  }
  await requireOpening(p.month);
  if((await database.prepare('SELECT id FROM treasury_methods WHERE id IN (?,?)').bind(p.fromMethodId,p.toMethodId).all()).results.length!==2)throw new TreasuryTransferError('اختر طرق دفع موجودة في الخزنة.');
  const replay=`EXISTS(SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer})`;
  await write([
    guard(`${replay} OR (NOT EXISTS(SELECT 1 FROM treasury_transfers WHERE id=?) AND EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1)
      AND (SELECT COUNT(*) FROM treasury_methods WHERE id IN (?,?))=2)`,...transferArgs(p),p.id,p.month,p.version,p.fromMethodId,p.toMethodId),
    database.prepare(`INSERT INTO treasury_transfer_guard(value) SELECT CASE WHEN ${replay} OR (${availableFundsSql})>=? THEN 1 ELSE 0 END`)
      .bind(...transferArgs(p),p.month,p.fromMethodId,p.date,p.amountCents),
    database.prepare(`INSERT INTO treasury_transfers(id,month,date,from_method_id,to_method_id,amount_cents,note,reference,author,created_by)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM treasury_transfers WHERE id=?)`)
      .bind(...transferArgs(p),actor.displayName||actor.username,actor.userId,p.id),
    database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=? AND changes()=1').bind(p.month),
  ]);
}

export async function cancelTreasuryTransfer(p:TreasuryCancelTransferInput,actor:Actor) {
  const transfer=await database.prepare('SELECT * FROM treasury_transfers WHERE id=? AND month=?').bind(p.id,p.month).first<TransferRow>();
  if(!transfer)throw new TreasuryTransferError('التحويل غير موجود في الشهر المختار.',404);
  if(transfer.cancelled_at!==null){
    if(transfer.cancellation_reason!==p.reason)throw new TreasuryTransferError('التحويل مُلغى بالفعل. لا يمكن تغيير سبب الإلغاء.',409);
    return;
  }
  await requireOpening(p.month);
  const original={...p,date:transfer.date,fromMethodId:transfer.from_method_id,toMethodId:transfer.to_method_id,amountCents:transfer.amount_cents,note:transfer.note,reference:transfer.reference};
  const replay='EXISTS(SELECT 1 FROM treasury_transfers WHERE id=? AND month=? AND cancelled_at IS NOT NULL AND cancellation_reason=?)';
  const replayArgs=[p.id,p.month,p.reason];
  await write([
    guard(`${replay} OR (EXISTS(SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer} AND cancelled_at IS NULL)
      AND EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1))`,...replayArgs,...transferArgs(original),p.month,p.version),
    database.prepare(`INSERT INTO treasury_transfer_guard(value) SELECT CASE WHEN ${replay} OR (${availableFundsSql})>=? THEN 1 ELSE 0 END`)
      .bind(...replayArgs,p.month,transfer.to_method_id,transfer.date,transfer.amount_cents),
    database.prepare(`UPDATE treasury_transfers SET cancelled_at=CURRENT_TIMESTAMP,cancelled_by=?,cancelled_by_user_id=?,cancellation_reason=?
      WHERE id=? AND month=? AND cancelled_at IS NULL`).bind(actor.displayName||actor.username,actor.userId,p.reason,p.id,p.month),
    database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=? AND changes()=1').bind(p.month),
  ],true);
}
