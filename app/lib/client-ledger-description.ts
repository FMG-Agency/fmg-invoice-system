import { createHash } from 'node:crypto';
import { database } from './database';
import type { ClientLedgerEntry } from './client-ledger-types';

type Row = Record<string, unknown>;
export type LedgerDescriptionSource = 'invoice' | 'transaction';
const text = (value: unknown) => String(value ?? '');
const title = (value: unknown) => text(value).replace(/\s+/g, ' ').trim();
const identityColumn = 'ledger_description_identity';
const sourceTables = {invoice:'documents',transaction:'client_financial_transactions'} as const;

/** Tokens identify a source occurrence, including when an integer ID/serial is reused. */
export async function ensureClientLedgerDescriptions() {
  await database.prepare(`CREATE TABLE IF NOT EXISTS client_ledger_descriptions (
    source TEXT NOT NULL CHECK(source IN ('invoice','transaction')), source_id INTEGER NOT NULL,
    source_identity TEXT NOT NULL, client_id INTEGER NOT NULL, source_created_at TEXT NOT NULL,
    source_key TEXT NOT NULL, description TEXT, category TEXT, version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(source,source_id,source_identity,client_id,source_created_at,source_key)
  )`).run();
  const overrideColumns=(await database.prepare('PRAGMA table_info(client_ledger_descriptions)').all<{name:string}>()).results;
  if(!overrideColumns.some(column=>column.name==='category')) {
    try { await database.prepare('ALTER TABLE client_ledger_descriptions ADD COLUMN category TEXT').run(); }
    catch(error) { if(!/duplicate column name/i.test(String(error)))throw error; }
  }
  for (const table of Object.values(sourceTables)) {
    const columns = (await database.prepare(`PRAGMA table_info(${table})`).all<{name:string}>()).results;
    if (!columns.some(column=>column.name===identityColumn)) {
      try { await database.prepare(`ALTER TABLE ${table} ADD COLUMN ${identityColumn} TEXT NOT NULL DEFAULT ''`).run(); }
      catch(error) { if (!/duplicate column name/i.test(String(error))) throw error; }
    }
    const statements = [
      database.prepare(`CREATE TRIGGER IF NOT EXISTS ${table}_ledger_description_insert AFTER INSERT ON ${table}
        WHEN NEW.${identityColumn}='' BEGIN
          UPDATE ${table} SET ${identityColumn}=lower(hex(randomblob(16))) WHERE id=NEW.id;
        END`),
      database.prepare(`UPDATE ${table} SET ${identityColumn}=lower(hex(randomblob(16))) WHERE ${identityColumn}=''`),
    ];
    if (columns.some(column=>column.name==='client_id')) statements.push(database.prepare(`CREATE TRIGGER IF NOT EXISTS ${table}_ledger_description_client AFTER UPDATE OF client_id ON ${table}
      WHEN OLD.client_id IS NOT NEW.client_id BEGIN
        UPDATE ${table} SET ${identityColumn}=lower(hex(randomblob(16))) WHERE id=NEW.id;
      END`));
    await database.batch(statements);
  }
}

/** The invoice serial remains the reference; descriptions come from its service titles. */
export function invoiceLedgerDescription(row: Row, category?: Row) {
  let items: Row[] = [];
  try {
    const parsed: unknown = JSON.parse(text(row.items_json) || '[]');
    if (Array.isArray(parsed)) items = parsed.filter((item): item is Row=>Boolean(item)&&typeof item==='object'&&!Array.isArray(item));
  } catch { /* A legacy invoice without valid line-item JSON still has a project or serial. */ }
  const packages = items.filter(item=>item.kind==='package'&&!text(item.parentBundleId).trim());
  const baseItems = items.filter(item=>item.kind!=='addon'&&!text(item.parentBundleId).trim());
  const mediaGuide=category
    ? title(category.prefix).toUpperCase()==='MG'||title(category.name).toLowerCase()==='media guide'
    : /(?:^|-)Q?MG-?\d+$/i.test(text(row.generated_code));
  const selected = mediaGuide&&packages.length ? packages : baseItems;
  const titles = [...new Set(selected.map(item=>title(item.description)).filter(Boolean))];
  return titles.join(' + ') || title(row.project) || text(row.generated_code);
}

export function ledgerDescriptionIdentity(source: LedgerDescriptionSource, row: Row) {
  return [source,Number(row.id),text(row[identityColumn]),Number(row.client_id),text(row.created_at),source==='transaction'?text(row.source_key):text(row.generated_code)] as const;
}
export function ledgerDescriptionIdentityKey(source: LedgerDescriptionSource, row: Row) {
  return JSON.stringify(ledgerDescriptionIdentity(source,row));
}
export function storedLedgerDescriptionKey(row: Row) {
  return JSON.stringify([row.source,Number(row.source_id),text(row.source_identity),Number(row.client_id),text(row.source_created_at),text(row.source_key)]);
}

const sourceFields = {
  invoice:['id','type','client_id','created_at','updated_at','generated_code','project','items_json','category_id','currency','date','total','status',identityColumn],
  transaction:['id','client_id','document_id','type','amount','ledger_sign','currency','transaction_date','payment_method','reference','notes','source_key','ledger_description','ledger_category','created_at','updated_at',identityColumn],
} as const;
function sourceSnapshot(source: LedgerDescriptionSource,row: Row) {
  return sourceFields[source].map(field=>[field,row[field]??null]);
}
export function ledgerDescriptionVersion(source: LedgerDescriptionSource,row: Row,revision:number) {
  return createHash('sha256').update(JSON.stringify([source,sourceSnapshot(source,row),revision])).digest('hex');
}
/** Display labels never change the underlying posting type or treasury category. */
export function transactionLedgerCategory(row:Row) {
  const type=text(row.type);
  const treasurySettlement=text(row.source_key).startsWith('treasury-payment:')&&type==='refund';
  const negativeCredit=Math.round(Number(row.amount??0)*100)*Number(row.ledger_sign??1)<0&&['payment','credit'].includes(type);
  return text(row.ledger_category)||(treasurySettlement||negativeCredit?'تسوية':'');
}

export function resolvedLedgerDescription(source: LedgerDescriptionSource,row: Row,defaultDescription:string,overrides:Map<string,Row>,defaultCategory=''): Pick<ClientLedgerEntry,'description'|'descriptionEditable'|'descriptionVersion'|'descriptionOverride'|'defaultDescription'|'category'|'categoryOverride'|'defaultCategory'> {
  const override=overrides.get(ledgerDescriptionIdentityKey(source,row));
  const overridden=typeof override?.description==='string';
  const categoryOverridden=typeof override?.category==='string';
  return {
    description:overridden?String(override.description):defaultDescription,
    descriptionEditable:true,
    descriptionVersion:ledgerDescriptionVersion(source,row,Number(override?.version??0)),
    descriptionOverride:overridden,
    defaultDescription,
    category:categoryOverridden?String(override.category):defaultCategory,
    categoryOverride:categoryOverridden,
    defaultCategory,
  };
}

export const ledgerDescriptionIdentityWhere='source=? AND source_id=? AND source_identity=? AND client_id=? AND source_created_at=? AND source_key=?';
export function ledgerDescriptionSourceGuard(source: LedgerDescriptionSource,row: Row) {
  const fields=sourceFields[source].filter(field=>Object.hasOwn(row,field));
  const eligible=source==='invoice'
    ? `s.type='invoice' AND s.status IN ('Sent','Approved','Paid','Partially paid') AND NOT EXISTS(SELECT 1 FROM client_ledger_invoice_exclusions e WHERE e.document_id=s.id AND e.document_created_at=s.created_at)`
    : `s.source_key LIKE 'treasury-payment:%'`;
  return {
    sql:`EXISTS(SELECT 1 FROM ${sourceTables[source]} s WHERE ${fields.map(field=>`s.${field} IS ?`).join(' AND ')} AND ${eligible})`,
    args:fields.map(field=>row[field]??null),
  };
}
