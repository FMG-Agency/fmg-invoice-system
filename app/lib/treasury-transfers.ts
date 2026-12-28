import { database, type DatabaseStatement } from './database';
import { archiveStatement,ensureTrash } from './trash';

export class TreasuryTransferError extends Error {
  constructor(message:string,readonly status=400){super(message);}
}
export type TreasuryTransferInput={id:string;month:string;version:number;date:string;fromMethodId:number;toMethodId:number;amountCents:number;note:string;reference:string};
export type TreasuryCancelTransferInput={id:string;month:string;version:number;reason:string;expectedRevision?:number};
export type TreasuryEditTransferInput=TreasuryTransferInput&{expectedRevision:number};
export type TreasuryDeleteTransferInput={id:string;month:string;version:number;expectedRevision:number};
type Actor={userId:number;displayName:string;username:string};
type TransferRow={id:string;month:string;date:string;from_method_id:number;to_method_id:number;amount_cents:number;note:string;reference:string;cancelled_at:string|null;cancellation_reason:string;revision:number;author:string;created_by:number|null;created_at:string;updated_at:string;updated_by:string;updated_by_user_id:number|null;cancelled_by:string;cancelled_by_user_id:number|null};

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
  const columns=(await database.prepare('PRAGMA table_info(treasury_transfers)').all<{name:string}>()).results;
  for(const [name,definition] of [['revision','INTEGER NOT NULL DEFAULT 0'],['updated_at',"TEXT NOT NULL DEFAULT ''"],['updated_by',"TEXT NOT NULL DEFAULT ''"],['updated_by_user_id','INTEGER']] as const)if(!columns.some(column=>column.name===name)){
    try{await database.prepare(`ALTER TABLE treasury_transfers ADD COLUMN ${name} ${definition}`).run();}
    catch(error){if(!/duplicate column name/i.test(String(error)))throw error;}
  }
  await database.batch([
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_transfer_registry(id TEXT PRIMARY KEY,month TEXT NOT NULL,last_revision INTEGER NOT NULL DEFAULT 0,deleted_at TEXT)`),
    database.prepare('INSERT OR IGNORE INTO treasury_transfer_registry(id,month,last_revision) SELECT id,month,revision FROM treasury_transfers'),
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_transfer_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,transfer_id TEXT NOT NULL,action TEXT NOT NULL,before_json TEXT NOT NULL,after_json TEXT NOT NULL,actor TEXT NOT NULL,actor_user_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    database.prepare('CREATE INDEX IF NOT EXISTS treasury_transfer_audit_transfer ON treasury_transfer_audit(transfer_id,id)'),
  ]);
}

export const treasuryTransfersSelect=`SELECT t.id,t.month,t.date,t.from_method_id AS fromMethodId,f.name AS fromMethodName,
  t.to_method_id AS toMethodId,m.name AS toMethodName,t.amount_cents AS amountCents,t.note,t.reference,t.author,t.created_at AS createdAt,
  t.cancelled_at AS cancelledAt,t.cancelled_by AS cancelledBy,t.cancellation_reason AS cancellationReason,t.revision,t.updated_at AS updatedAt,t.updated_by AS updatedBy
  FROM treasury_transfers t JOIN treasury_methods f ON f.id=t.from_method_id JOIN treasury_methods m ON m.id=t.to_method_id`;

// Funds must exist on the selected day and remain available for later recorded movements.
// Same-day events are aggregated because the cashbook records dates, not transaction times.
function walletMinimumSql(bounded=false){return `WITH context(month,method_id,at_date${bounded?',end_date':''}) AS (VALUES(?,?,?${bounded?',?':''})),
  opening AS (SELECT COALESCE(SUM(b.amount_cents),0) AS amount FROM treasury_opening_balances b,context x WHERE b.month=x.month AND b.method_id=x.method_id),
  movements(date,delta) AS (
    SELECT e.date,(CASE WHEN e.kind='income' THEN 1 ELSE -1 END)*e.amount_cents*e.income_sign*e.expense_sign
      FROM treasury_entries e,context x WHERE e.month=x.month AND e.method_id=x.method_id
    UNION ALL SELECT t.date,(CASE WHEN t.to_method_id=x.method_id THEN t.amount_cents ELSE 0 END)-(CASE WHEN t.from_method_id=x.method_id THEN t.amount_cents ELSE 0 END)
      FROM treasury_transfers t,context x WHERE t.month=x.month AND t.cancelled_at IS NULL AND (t.from_method_id=x.method_id OR t.to_method_id=x.method_id)
  ),daily AS (SELECT date,SUM(delta) AS delta FROM movements GROUP BY date),
  running AS (SELECT date,(SELECT amount FROM opening)+SUM(delta) OVER(ORDER BY date ROWS UNBOUNDED PRECEDING) AS balance FROM daily),
  available AS (SELECT (SELECT amount FROM opening)+COALESCE((SELECT SUM(delta) FROM movements WHERE date<=x.at_date),0) AS balance FROM context x
    UNION ALL SELECT r.balance FROM running r,context x WHERE r.date>x.at_date ${bounded?'AND (x.end_date IS NULL OR r.date<x.end_date)':''})
  SELECT MIN(balance) FROM available`;}
const availableFundsSql=walletMinimumSql();

const identicalTransfer='id=? AND month=? AND date=? AND from_method_id=? AND to_method_id=? AND amount_cents=? AND note=? AND reference=?';
const transferArgs=(p:TreasuryTransferInput)=>[p.id,p.month,p.date,p.fromMethodId,p.toMethodId,p.amountCents,p.note,p.reference];
const guard=(condition:string,...args:unknown[])=>database.prepare(`INSERT INTO treasury_guard(value) SELECT CASE WHEN ${condition} THEN 1 ELSE 0 END`).bind(...args);
async function write(statements:DatabaseStatement[],cancellation=false,failureMessage?:string) {
  try {await database.batch([...statements,database.prepare('DELETE FROM treasury_transfer_guard'),database.prepare('DELETE FROM treasury_guard')]);}
  catch(error){
    if(String(error).includes('treasury_transfer_funds'))throw new TreasuryTransferError(failureMessage||(cancellation
      ? 'لا يمكن إلغاء التحويل لأن رصيد الجهة المستلمة لا يكفي لعكس المبلغ. راجع الحركات والتحويلات اللاحقة أولًا.'
      : 'رصيد الجهة المحوّل منها لا يكفي في تاريخ التحويل أو بعد الحركات المسجلة لاحقًا. لا يمكن استخدام إيراد بتاريخ لاحق لتمويل التحويل.'));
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
  if(await database.prepare('SELECT 1 FROM treasury_transfer_registry WHERE id=?').bind(p.id).first())throw new TreasuryTransferError('هذا التحويل محذوف أو سبق استخدام رقمه. يمكنك استعادته من سلة المهملات بدل إنشاء نسخة مكررة.',409);
  await requireOpening(p.month);
  if((await database.prepare('SELECT id FROM treasury_methods WHERE id IN (?,?)').bind(p.fromMethodId,p.toMethodId).all()).results.length!==2)throw new TreasuryTransferError('اختر طرق دفع موجودة في الخزنة.');
  const replay=`EXISTS(SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer})`;
  await write([
    guard(`${replay} OR (NOT EXISTS(SELECT 1 FROM treasury_transfer_registry WHERE id=?) AND NOT EXISTS(SELECT 1 FROM treasury_transfers WHERE id=?) AND EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1)
      AND (SELECT COUNT(*) FROM treasury_methods WHERE id IN (?,?))=2)`,...transferArgs(p),p.id,p.id,p.month,p.version,p.fromMethodId,p.toMethodId),
    database.prepare(`INSERT INTO treasury_transfer_guard(value) SELECT CASE WHEN ${replay} OR (${availableFundsSql})>=? THEN 1 ELSE 0 END`)
      .bind(...transferArgs(p),p.month,p.fromMethodId,p.date,p.amountCents),
    database.prepare(`INSERT INTO treasury_transfers(id,month,date,from_method_id,to_method_id,amount_cents,note,reference,author,created_by)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM treasury_transfers WHERE id=?)`)
      .bind(...transferArgs(p),actor.displayName||actor.username,actor.userId,p.id),
    database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=? AND changes()=1').bind(p.month),
    database.prepare('INSERT OR IGNORE INTO treasury_transfer_registry(id,month,last_revision) SELECT id,month,revision FROM treasury_transfers WHERE id=?').bind(p.id),
  ]);
}

export async function cancelTreasuryTransfer(p:TreasuryCancelTransferInput,actor:Actor) {
  const transfer=await database.prepare('SELECT * FROM treasury_transfers WHERE id=? AND month=?').bind(p.id,p.month).first<TransferRow>();
  if(!transfer)throw new TreasuryTransferError('التحويل غير موجود في الشهر المختار.',404);
  if(transfer.cancelled_at!==null){
    if(transfer.cancellation_reason!==p.reason)throw new TreasuryTransferError('التحويل مُلغى بالفعل. لا يمكن تغيير سبب الإلغاء.',409);
    return;
  }
  if(p.expectedRevision!==undefined&&p.expectedRevision!==transfer.revision)throw new TreasuryTransferError('التحويل اتعدل. حدّث بياناته قبل الإلغاء.',409);
  await requireOpening(p.month);
  const original={...p,date:transfer.date,fromMethodId:transfer.from_method_id,toMethodId:transfer.to_method_id,amountCents:transfer.amount_cents,note:transfer.note,reference:transfer.reference};
  const replay='EXISTS(SELECT 1 FROM treasury_transfers WHERE id=? AND month=? AND cancelled_at IS NOT NULL AND cancellation_reason=?)';
  const replayArgs=[p.id,p.month,p.reason];
  await write([
    guard(`${replay} OR (EXISTS(SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer} AND revision=? AND cancelled_at IS NULL)
      AND EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1))`,...replayArgs,...transferArgs(original),transfer.revision,p.month,p.version),
    database.prepare(`INSERT INTO treasury_transfer_guard(value) SELECT CASE WHEN ${replay} OR (${availableFundsSql})>=? THEN 1 ELSE 0 END`)
      .bind(...replayArgs,p.month,transfer.to_method_id,transfer.date,transfer.amount_cents),
    database.prepare(`UPDATE treasury_transfers SET cancelled_at=CURRENT_TIMESTAMP,cancelled_by=?,cancelled_by_user_id=?,cancellation_reason=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=?,updated_by_user_id=?
      WHERE id=? AND month=? AND cancelled_at IS NULL`).bind(actor.displayName||actor.username,actor.userId,p.reason,actor.displayName||actor.username,actor.userId,p.id,p.month),
    database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=? AND changes()=1').bind(p.month),
    database.prepare('UPDATE treasury_transfer_registry SET last_revision=(SELECT revision FROM treasury_transfers WHERE id=?) WHERE id=?').bind(p.id,p.id),
  ],true);
}

const transferColumns=['id','month','date','from_method_id','to_method_id','amount_cents','note','reference','author','created_by','created_at','cancelled_at','cancelled_by','cancelled_by_user_id','cancellation_reason','revision','updated_at','updated_by','updated_by_user_id'] as const;
function asInput(row:TransferRow):TreasuryTransferInput {
  return {id:row.id,month:row.month,version:0,date:row.date,fromMethodId:row.from_method_id,toMethodId:row.to_method_id,amountCents:row.amount_cents,note:row.note,reference:row.reference};
}
function flow(row:TransferRow|null){return row&&row.cancelled_at===null?asInput(row):null;}

/** Validate the net replacement only where it lowers a wallet's cumulative balance. */
function replacementGuards(month:string,before:TreasuryTransferInput|null,after:TreasuryTransferInput|null,replay?:{sql:string;args:unknown[]}) {
  const methods=new Set([before?.fromMethodId,before?.toMethodId,after?.fromMethodId,after?.toMethodId].filter((value):value is number=>value!==undefined));
  const dates=[...new Set([before?.date,after?.date].filter((value):value is string=>value!==undefined))].sort();
  const effect=(entry:TreasuryTransferInput|null,method:number,date:string)=>!entry||entry.date>date?0:(entry.toMethodId===method?entry.amountCents:0)-(entry.fromMethodId===method?entry.amountCents:0);
  const statements:DatabaseStatement[]=[];
  for(const method of methods)for(let index=0;index<dates.length;index++){
    const date=dates[index],end=dates[index+1]??null;
    if(effect(after,method,date)-effect(before,method,date)>=0)continue;
    statements.push(database.prepare(`INSERT INTO treasury_transfer_guard(value) SELECT CASE WHEN ${replay?`(${replay.sql}) OR `:''}(${walletMinimumSql(true)})>=0 THEN 1 ELSE 0 END`)
      .bind(...(replay?.args??[]),month,method,date,end));
  }
  return statements;
}
function auditStatement(action:string,before:TransferRow|null,id:string,actor:Actor,condition?:{sql:string;args:unknown[]}) {
  const current=`COALESCE((SELECT json_object(${transferColumns.map(column=>`'${column}',t.${column}`).join(',')}) FROM treasury_transfers t WHERE t.id=?),'null')`;
  return database.prepare(`INSERT INTO treasury_transfer_audit(transfer_id,action,before_json,after_json,actor,actor_user_id)
    SELECT ?,?,?,${current},?,? ${condition?`WHERE ${condition.sql}`:''}`)
    .bind(id,action,JSON.stringify(before),id,actor.displayName||actor.username,actor.userId,...(condition?.args??[]));
}
async function currentTransfer(p:TreasuryDeleteTransferInput){
  const row=await database.prepare('SELECT * FROM treasury_transfers WHERE id=? AND month=?').bind(p.id,p.month).first<TransferRow>();
  if(!row)throw new TreasuryTransferError('التحويل غير موجود أو تم حذفه.',404);
  if(row.revision!==p.expectedRevision)throw new TreasuryTransferError('التحويل اتعدل. حدّث بياناته قبل المحاولة مرة أخرى.',409);
  return row;
}
export async function editTreasuryTransfer(p:TreasuryEditTransferInput,actor:Actor) {
  if(!p.date.startsWith(p.month+'-'))throw new TreasuryTransferError('تاريخ التحويل لازم يكون داخل الشهر المختار.');
  if(p.fromMethodId===p.toMethodId)throw new TreasuryTransferError('اختر جهتين مختلفتين للتحويل.');
  const old=await currentTransfer(p);
  if(old.cancelled_at!==null)throw new TreasuryTransferError('لا يمكن تعديل تحويل مُلغى. يمكنك حذفه أو إنشاء تحويل جديد.',409);
  await requireOpening(p.month);
  if((await database.prepare('SELECT id FROM treasury_methods WHERE id IN (?,?)').bind(p.fromMethodId,p.toMethodId).all()).results.length!==2)throw new TreasuryTransferError('اختر طرق دفع موجودة في الخزنة.');
  await write([
    guard(`EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1)
      AND EXISTS(SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer} AND revision=? AND cancelled_at IS NULL)
      AND (SELECT COUNT(*) FROM treasury_methods WHERE id IN (?,?))=2`,p.month,p.version,...transferArgs(asInput(old)),p.expectedRevision,p.fromMethodId,p.toMethodId),
    database.prepare(`UPDATE treasury_transfers SET date=?,from_method_id=?,to_method_id=?,amount_cents=?,note=?,reference=?,revision=revision+1,
      updated_at=CURRENT_TIMESTAMP,updated_by=?,updated_by_user_id=? WHERE id=? AND month=? AND revision=? AND cancelled_at IS NULL`)
      .bind(p.date,p.fromMethodId,p.toMethodId,p.amountCents,p.note,p.reference,actor.displayName||actor.username,actor.userId,p.id,p.month,p.expectedRevision),
    ...replacementGuards(p.month,flow(old),p),
    auditStatement('edit',old,p.id,actor),
    database.prepare('UPDATE treasury_transfer_registry SET last_revision=? WHERE id=? AND month=? AND deleted_at IS NULL').bind(p.expectedRevision+1,p.id,p.month),
    database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=?').bind(p.month),
  ],false,'التعديل سيجعل رصيد إحدى جهات الدفع سالبًا في تاريخ الحركة أو بعد الحركات اللاحقة. راجع المبلغ والتاريخ والجهات أولًا.');
}

export async function deleteTreasuryTransfer(p:TreasuryDeleteTransferInput,actor:Actor) {
  const old=await database.prepare('SELECT * FROM treasury_transfers WHERE id=? AND month=?').bind(p.id,p.month).first<TransferRow>();
  if(!old){
    if(await database.prepare('SELECT 1 FROM treasury_transfer_registry WHERE id=? AND month=? AND deleted_at IS NOT NULL AND last_revision=?').bind(p.id,p.month,p.expectedRevision).first())return;
    throw new TreasuryTransferError('التحويل غير موجود أو تغير منذ فتح الصفحة.',404);
  }
  if(old.revision!==p.expectedRevision)throw new TreasuryTransferError('التحويل اتعدل. حدّث بياناته قبل الحذف.',409);
  await requireOpening(p.month);
  const replay={sql:'EXISTS(SELECT 1 FROM treasury_transfer_registry WHERE id=? AND month=? AND deleted_at IS NOT NULL AND last_revision=?) AND NOT EXISTS(SELECT 1 FROM treasury_transfers WHERE id=?)',args:[p.id,p.month,p.expectedRevision,p.id]};
  await write([
    guard(`(${replay.sql}) OR (EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1)
      AND EXISTS(SELECT 1 FROM treasury_transfers WHERE ${identicalTransfer} AND revision=? AND cancelled_at IS ?))`,...replay.args,p.month,p.version,...transferArgs(asInput(old)),p.expectedRevision,old.cancelled_at),
    await archiveStatement('treasury_transfers','id=? AND month=? AND revision=?',[p.id,p.month,p.expectedRevision],actor),
    database.prepare('DELETE FROM treasury_transfers WHERE id=? AND month=? AND revision=?').bind(p.id,p.month,p.expectedRevision),
    database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=? AND changes()=1').bind(p.month),
    ...replacementGuards(p.month,flow(old),null,replay),
    auditStatement('delete',old,p.id,actor,{sql:'EXISTS(SELECT 1 FROM treasury_transfer_registry WHERE id=? AND month=? AND deleted_at IS NULL)',args:[p.id,p.month]}),
    database.prepare('UPDATE treasury_transfer_registry SET deleted_at=CURRENT_TIMESTAMP,last_revision=? WHERE id=? AND month=? AND deleted_at IS NULL').bind(p.expectedRevision,p.id,p.month),
  ],false,'لا يمكن حذف التحويل لأن عكس أثره سيجعل رصيد الجهة المستلمة سالبًا. راجع الحركات اللاحقة أولًا.');
}

/** Trash restoration is a guarded financial write, never the generic row reinsert path. */
export async function restoreTreasuryTransfer(trashId:number,actor?:Actor) {
  await ensureTrash();await ensureTreasuryTransfers();
  const item=await database.prepare("SELECT source_id,snapshot_json FROM trash_items WHERE id=? AND source_table='treasury_transfers' AND expires_at>datetime('now')").bind(trashId).first<{source_id:string;snapshot_json:string}>();
  if(!item)throw new TreasuryTransferError('هذا التحويل انتهت مدة الاحتفاظ به أو لم يعد في سلة المهملات.',404);
  const snapshot=JSON.parse(item.snapshot_json) as {row:TransferRow};
  const old=snapshot.row;
  if(!old||old.id!==String(item.source_id)||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(old.month)||!old.date.startsWith(old.month+'-')||!Number.isSafeInteger(old.amount_cents)||old.amount_cents<=0||old.amount_cents>100_000_000_000||!Number.isSafeInteger(old.revision)||old.revision<0||old.from_method_id===old.to_method_id)throw new TreasuryTransferError('بيانات التحويل المحفوظة غير صحيحة.');
  const month=await database.prepare('SELECT version,opening_set FROM treasury_months WHERE month=?').bind(old.month).first<{version:number;opening_set:number}>();
  if(!month?.opening_set)throw new TreasuryTransferError('حدد الرصيد الافتتاحي للشهر قبل استعادة التحويل.');
  const restoredActor=actor??{userId:0,displayName:'Restored from Trash',username:'Trash'};
  const next={...old,revision:old.revision+1,updated_by:restoredActor.displayName||restoredActor.username,updated_by_user_id:actor?.userId??null};
  const fields=transferColumns.filter(column=>column!=='updated_at');
  try{
    await write([
      guard(`EXISTS(SELECT 1 FROM trash_items WHERE id=? AND source_table='treasury_transfers' AND source_id=? AND snapshot_json=? AND expires_at>datetime('now'))
        AND EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=? AND opening_set=1)
        AND EXISTS(SELECT 1 FROM treasury_transfer_registry WHERE id=? AND month=? AND deleted_at IS NOT NULL AND last_revision=?)
        AND NOT EXISTS(SELECT 1 FROM treasury_transfers WHERE id=?)`,trashId,old.id,item.snapshot_json,old.month,month.version,old.id,old.month,old.revision,old.id),
      database.prepare(`INSERT INTO treasury_transfers(${fields.join(',')},updated_at) VALUES(${fields.map(()=>'?').join(',')},CURRENT_TIMESTAMP)`).bind(...fields.map(field=>next[field]??null)),
      ...replacementGuards(old.month,null,flow(next)),
      database.prepare('UPDATE treasury_transfer_registry SET deleted_at=NULL,last_revision=? WHERE id=? AND month=?').bind(next.revision,old.id,old.month),
      auditStatement('restore',old,old.id,restoredActor),
      database.prepare("DELETE FROM trash_items WHERE id=? AND expires_at>datetime('now')").bind(trashId),
      database.prepare('UPDATE treasury_months SET version=version+1 WHERE month=?').bind(old.month),
    ],false,'رصيد الجهة المحوّل منها لا يسمح باستعادة التحويل حاليًا. راجع أرصدة وتواريخ الحركات أولًا.');
  }catch(error){if(String(error).includes('treasury_changed'))throw new TreasuryTransferError('بيانات التحويل أو الشهر اتغيرت أثناء الاستعادة. حدّث الصفحة وحاول مرة أخرى.',409);throw error;}
}
