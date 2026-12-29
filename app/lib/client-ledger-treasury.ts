import { database } from './database';
import { ClientLedgerError, ensureClientLedger } from './client-ledger';
import { ledgerDescriptionIdentity, ledgerDescriptionIdentityWhere, ledgerDescriptionSourceGuard, ledgerDescriptionVersion, transactionLedgerCategory } from './client-ledger-description';
import { ensureTreasury, treasuryState } from './treasury';
import type { LedgerTreasuryEditContext } from './client-ledger-types';

type Row = Record<string, unknown>;
const sourcePrefix = 'treasury-payment:';

/** Resolve the original receipt, never a caller-selected replacement source. */
export async function treasuryLedgerSource(transactionId:number,clientId:number) {
  await ensureClientLedger();
  const row=await database.prepare('SELECT * FROM client_financial_transactions WHERE id=? AND client_id=?').bind(transactionId,clientId).first<Row>();
  if(!row || !String(row.source_key).startsWith(sourcePrefix)) throw new ClientLedgerError('حركة الخزنة المرتبطة غير موجودة.',404);
  const id=String(row.source_key).slice(sourcePrefix.length);
  const original=await database.prepare("SELECT id,month,client_id FROM treasury_entries WHERE id=? AND client_id=? AND ledger_linked=1 AND kind='income'").bind(id,clientId).first<{id:string;month:string;client_id:number}>();
  if(!original) throw new ClientLedgerError('حركة الخزنة الأصلية اتغيرت أو لم تعد مرتبطة بهذا العميل. حدّث الكشف.',409);
  const identity=ledgerDescriptionIdentity('transaction',row);
  const override=await database.prepare(`SELECT description,category,version FROM client_ledger_descriptions WHERE ${ledgerDescriptionIdentityWhere}`).bind(...identity).first<Row>();
  const revision=Number(override?.version??0);
  return {row,original,identity,revision,description:typeof override?.description==='string'?override.description:null,category:typeof override?.category==='string'?override.category:null,defaultCategory:transactionLedgerCategory(row),descriptionVersion:ledgerDescriptionVersion('transaction',row,revision)};
}

export async function getLedgerTreasuryEditContext(transactionId:number,clientId:number):Promise<LedgerTreasuryEditContext> {
  await ensureTreasury();
  const first=await treasuryLedgerSource(transactionId,clientId);
  const state=await treasuryState(first.original.month);
  const source=await treasuryLedgerSource(transactionId,clientId);
  const entry=state.entries.find(item=>item.id===source.original.id && item.clientId===clientId && item.postToClientAccount);
  const sourceGuard=ledgerDescriptionSourceGuard('transaction',source.row);
  // Keep the source token, custom name, and the returned month snapshot coherent.
  const current=await database.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM treasury_months WHERE month=? AND version=?) AND ${sourceGuard.sql}
    AND COALESCE((SELECT version FROM client_ledger_descriptions WHERE ${ledgerDescriptionIdentityWhere}),0)=?`)
    .bind(state.month,state.version,...sourceGuard.args,...source.identity,source.revision).first();
  if(!entry || state.month!==source.original.month || !current) throw new ClientLedgerError('الحركة اتغيرت أثناء تحميلها. افتح التعديل مرة أخرى.',409);
  return {state,entry,ledger:{transactionId,clientId,descriptionVersion:source.descriptionVersion,description:source.description,category:source.category,defaultCategory:source.defaultCategory}};
}

/** These guards execute in the same transaction as source and projection writes. */
export function treasuryLedgerEditGuards(source:Awaited<ReturnType<typeof treasuryLedgerSource>>) {
  const current=ledgerDescriptionSourceGuard('transaction',source.row);
  const guard=(condition:string,...args:unknown[])=>database.prepare(`INSERT INTO treasury_guard(value) SELECT CASE WHEN ${condition} THEN 1 ELSE 0 END`).bind(...args);
  return [
    guard(current.sql,...current.args),
    guard(`COALESCE((SELECT version FROM client_ledger_descriptions WHERE ${ledgerDescriptionIdentityWhere}),0)=?`,...source.identity,source.revision),
    guard("EXISTS(SELECT 1 FROM treasury_entries WHERE id=? AND month=? AND client_id=? AND ledger_linked=1 AND kind='income')",source.original.id,source.original.month,source.original.client_id),
  ];
}

/** Client changes give the projection a new identity; write against that identity. */
export function treasuryLedgerDescriptionStatement(sourceId:string,description:string|null,category:string|null) {
  return database.prepare(`INSERT INTO client_ledger_descriptions(source,source_id,source_identity,client_id,source_created_at,source_key,description,category,version)
    SELECT 'transaction',id,ledger_description_identity,client_id,created_at,source_key,?,?,1 FROM client_financial_transactions WHERE source_key=?
    ON CONFLICT(source,source_id,source_identity,client_id,source_created_at,source_key)
    DO UPDATE SET description=excluded.description,category=excluded.category,version=client_ledger_descriptions.version+1`).bind(description,category,sourcePrefix+sourceId);
}
