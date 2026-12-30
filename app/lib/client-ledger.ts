import { clientTrialDates, inferClientType, retainerFeeForMonth } from "./client-engagement";
import { parseClientPaymentDay } from "./client-payment-schedule";
import { z } from 'zod';
import { database, type DatabaseStatement } from './database';
import { ensureClientFinanceDatabase } from './client-finance';
import { archiveStatement } from './trash';
import { reconcileInvoicePaymentStatement } from './invoice-payments';
import { ensureClientLedgerDescriptions, invoiceLedgerDescription, ledgerDescriptionIdentity, ledgerDescriptionIdentityWhere, ledgerDescriptionSourceGuard, ledgerDescriptionVersion, resolvedLedgerDescription, storedLedgerDescriptionKey, transactionLedgerCategory } from './client-ledger-description';
import type { AuthSession } from './auth-server';
import type { ClientLedgerAccount, ClientLedgerEntry, ClientLedgerInvoice, ClientLedgerPlan, ClientLedgerState, LedgerClientStatus } from './client-ledger-types';

const money = z.number().int().min(-100_000_000_000).max(100_000_000_000);
const nonzeroMoney = money.refine(value => value !== 0, 'Enter a non-zero amount.');
const id = z.number().int().positive();
const year = z.number().int().min(2000).max(2100);
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, 'Choose a valid date.');
const version = z.string().max(10000);
const status = z.enum(['active', 'inactive', 'hold', 'prospect', 'shoot']);
const descriptions = {
  category: z.string().trim().max(200).default(''), description: z.string().trim().max(2000).default(''),
  reference: z.string().trim().max(300).default(''), paymentMethod: z.string().trim().max(200).default(''),
};
export const clientLedgerQuery = z.object({ year, month: z.number().int().min(1).max(12).nullable(), currency, clientId: id.nullable() });
export type ClientLedgerQuery = z.infer<typeof clientLedgerQuery>;
export const clientLedgerAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('saveProfile'), clientId: id, version: z.number().int().nonnegative(), expectedDirectoryVersion: z.number().int().nonnegative().optional(), agencyKey: z.string().trim().min(1).max(80), status, activity: z.string().trim().max(300), startDate: z.union([date, z.literal('')]), paymentSchedule: z.string().trim().max(300), monthlyFeeCents: money.refine(v => v >= 0), contractStatus: z.string().trim().max(200), relationshipStage: z.string().trim().max(300), notes: z.string().trim().max(5000) }),
  z.object({ action: z.literal('saveTransaction'), id: id.optional(), version: version.optional(), requestId: z.string().uuid(), clientId: id, documentId: id.nullable(), type: z.enum(['charge', 'payment', 'credit', 'refund']), amountCents: nonzeroMoney, currency, date, ...descriptions }),
  z.object({ action: z.literal('saveHistory'), id, version, clientId: id, date: z.union([date, z.literal('')]), ...descriptions, debitCents: money, creditCents: money, isOpening: z.boolean() }),
  z.object({ action: z.literal('deleteEntry'), id, source: z.enum(['history', 'transaction']), version }),
  z.object({ action: z.literal('savePlan'), clientId: id, year, month: z.number().int().min(1).max(12), amountCents: money.refine(v => v >= 0), status: z.enum(['planned', 'confirmed', 'paused']), notes: z.string().trim().max(2000), version }),
  z.object({ action: z.literal('deletePlan'), clientId: id, year, month: z.number().int().min(1).max(12), version }),
  z.object({ action: z.literal('includeInvoice'), id, include: z.boolean() }),
  z.object({ action: z.literal('saveOpening'), clientId: id, currency, date, amountCents: money, version }),
  z.object({ action: z.literal('saveEntryDescription'), source:z.enum(['invoice','transaction']), id, clientId:id, version, description:z.string().trim().min(1).max(2000).nullable(), category:z.string().trim().min(1).max(200).nullable().optional() }),
]);
export type ClientLedgerAction = z.infer<typeof clientLedgerAction>;

type Row = Record<string, unknown>;
export class ClientLedgerError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const n = (value: unknown) => Number(value ?? 0);
const s = (value: unknown) => String(value ?? '');
const toCents = (value: unknown) => Math.round(n(value) * 100);
const activeInvoice = (value: unknown) => ['Sent', 'Approved', 'Paid', 'Partially paid'].includes(s(value));
export function invoiceLedgerSql(alias = 'd') {
  const excluded = `EXISTS(SELECT 1 FROM client_ledger_invoice_exclusions e WHERE e.document_id=${alias}.id AND e.document_created_at=${alias}.created_at)`;
  const posted = `(${alias}.type='invoice' AND ${alias}.status IN ('Sent','Approved','Paid','Partially paid') AND NOT ${excluded})`;
  const version = `json_object('id',${alias}.id,'createdAt',${alias}.created_at,'code',${alias}.generated_code,'clientId',${alias}.client_id,'currency',${alias}.currency,'date',${alias}.date,'total',${alias}.total,'updatedAt',${alias}.updated_at,'status',${alias}.status,'excluded',${excluded})`;
  return { excluded, posted, version };
}
const transactionVersion = (alias = '') => {
  const p = alias ? `${alias}.` : '';
  return `json_object('id',${p}id,'client_id',${p}client_id,'document_id',${p}document_id,'type',${p}type,'amount',${p}amount,'sign',${p}ledger_sign,'currency',${p}currency,'date',${p}transaction_date,'method',${p}payment_method,'reference',${p}reference,'notes',${p}notes,'source_key',${p}source_key,'description',${p}ledger_description,'category',${p}ledger_category,'created_at',${p}created_at,'updated_at',${p}updated_at)`;
};
const planVersion = `json_object('id',id,'amount',amount,'status',status,'notes',notes,'updated_at',updated_at)`;

// No workbook is imported by a GET request or by schema setup.
let ready: Promise<void> | null = null;
export async function ensureClientLedger() {
  ready ??= setupClientLedger();
  try { await ready; } catch (error) { ready = null; throw error; }
}
async function setupClientLedger() {
  await ensureClientFinanceDatabase();
  await database.batch([
    database.prepare(`CREATE TABLE IF NOT EXISTS client_ledger_profiles (
      client_id INTEGER PRIMARY KEY REFERENCES clients(id), agency_key TEXT NOT NULL DEFAULT 'fmg', status TEXT NOT NULL DEFAULT 'prospect',
      activity TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '', payment_schedule TEXT NOT NULL DEFAULT '', monthly_fee_cents INTEGER NOT NULL DEFAULT 0,
      contract_status TEXT NOT NULL DEFAULT '', relationship_stage TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0,
      imported INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    database.prepare(`CREATE TABLE IF NOT EXISTS client_ledger_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id), date TEXT NOT NULL DEFAULT '', reporting_year INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'EGP', category TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
      debit_cents INTEGER NOT NULL DEFAULT 0, credit_cents INTEGER NOT NULL DEFAULT 0, is_opening INTEGER NOT NULL DEFAULT 0,
      reference TEXT NOT NULL DEFAULT '', payment_method TEXT NOT NULL DEFAULT '', source_file TEXT NOT NULL DEFAULT '', source_sheet TEXT NOT NULL DEFAULT '',
      source_row INTEGER, source_key TEXT NOT NULL UNIQUE, version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    database.prepare('CREATE INDEX IF NOT EXISTS client_ledger_history_client_date ON client_ledger_history(client_id,currency,date)'),
    database.prepare('CREATE UNIQUE INDEX IF NOT EXISTS client_ledger_one_opening ON client_ledger_history(client_id,currency,reporting_year) WHERE is_opening=1'),
    database.prepare(`CREATE TABLE IF NOT EXISTS client_ledger_invoice_exclusions (document_id INTEGER NOT NULL, document_created_at TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', PRIMARY KEY(document_id,document_created_at))`),
    database.prepare(`CREATE TABLE IF NOT EXISTS client_ledger_imports (import_key TEXT PRIMARY KEY, source_file TEXT NOT NULL, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, client_count INTEGER NOT NULL, row_count INTEGER NOT NULL, excluded_count INTEGER NOT NULL, notes_json TEXT NOT NULL DEFAULT '[]')`),
    database.prepare('CREATE TABLE IF NOT EXISTS client_ledger_guard(value INTEGER CONSTRAINT client_ledger_changed CHECK(value=1))'),
  ]);
  const columns = (await database.prepare('PRAGMA table_info(client_financial_transactions)').all<{name: string}>()).results;
  for (const column of ['ledger_description', 'ledger_category']) if (!columns.some(c => c.name === column)) {
    try { await database.prepare(`ALTER TABLE client_financial_transactions ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`).run(); }
    catch (error) { if (!/duplicate column name/i.test(String(error))) throw error; }
  }
  await ensureClientLedgerDescriptions();
}

function baseEntry(row: Row, source: ClientLedgerEntry['source']): ClientLedgerEntry {
  return { key: `${source}:${row.id}`, id: n(row.id), clientId: n(row.client_id), documentId: null, date: '', year: 0, currency: s(row.currency) || 'EGP', category: '', description: '', debitCents: 0, creditCents: 0, balanceCents: 0, source, sourceLabel: '', version: '', editable: false, isOpening: false, reference: '', paymentMethod: '', author: '', sourceSheet: '', sourceRow: null, transactionType: null };
}
function compareEntries(left: ClientLedgerEntry, right: ClientLedgerEntry) {
  // A missing day remains undated; source row order is kept at the end of its year.
  return (left.date || `${left.year}-99-99`).localeCompare(right.date || `${right.year}-99-99`)
    || Number(right.isOpening) - Number(left.isOpening) || left.id - right.id || left.source.localeCompare(right.source);
}
function period(entry: ClientLedgerEntry, query: ClientLedgerQuery): 'before' | 'inside' | 'after' {
  if (!entry.date) return entry.year < query.year ? 'before' : entry.year === query.year && query.month === null ? 'inside' : 'after';
  const start = `${query.year}-${String(query.month || 1).padStart(2, '0')}-01`;
  const end = query.month === null ? `${query.year + 1}-01-01` : query.month === 12 ? `${query.year + 1}-01-01` : `${query.year}-${String(query.month + 1).padStart(2, '0')}-01`;
  return entry.date < start ? 'before' : entry.date < end ? 'inside' : 'after';
}

export async function getClientLedgerState(input: ClientLedgerQuery, options: {clientOnly?: boolean} = {}): Promise<ClientLedgerState> {
  const query = clientLedgerQuery.parse(input);
  const feeMonth = new Intl.DateTimeFormat("en-CA", {timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()).slice(0,7);
  if (options.clientOnly && query.clientId === null) throw new ClientLedgerError('Choose a client account.');
  const scoped = options.clientOnly === true;
  const scopeArgs = scoped ? [query.clientId] : [];
  await ensureClientLedger();
  // Client-facing statements never need treasury edit identifiers or setup.
  const treasuryColumns = scoped ? [] : (await database.prepare('PRAGMA table_info(treasury_entries)').all<{name:string}>()).results.map(column=>column.name);
  const hasTreasury = ['id','month','client_id','ledger_linked','kind'].every(column=>treasuryColumns.includes(column));
  const results = await database.batch([
    database.prepare(`SELECT c.id,COALESCE(NULLIF(c.company_name,''),c.name) AS name,c.agency_key AS client_agency,c.lifecycle_status AS client_status,
      c.activity AS client_activity,c.start_date AS client_start,c.payment_schedule AS client_schedule,c.monthly_fee AS client_fee,c.contract_status AS client_contract,c.relationship_stage AS client_stage,
      c.client_type,c.trial_enabled,c.post_trial_monthly_fee,c.directory_version,
      p.* FROM clients c LEFT JOIN client_ledger_profiles p ON p.client_id=c.id ${scoped ? 'WHERE c.id=?' : ''} ORDER BY name COLLATE NOCASE`).bind(...scopeArgs),
    database.prepare(`SELECT * FROM client_ledger_history ${scoped ? 'WHERE client_id=?' : ''}`).bind(...scopeArgs),
    database.prepare(`SELECT t.*,${transactionVersion('t')} AS ledger_version,COALESCE(u.display_name,u.username,'') AS author FROM client_financial_transactions t LEFT JOIN auth_users u ON u.id=t.created_by ${scoped ? 'WHERE t.client_id=?' : ''}`).bind(...scopeArgs),
    database.prepare(`SELECT d.*,EXISTS(SELECT 1 FROM client_ledger_invoice_exclusions e WHERE e.document_id=d.id AND e.document_created_at=d.created_at) AS excluded FROM documents d WHERE d.type='invoice' ${scoped ? 'AND d.client_id=?' : ''}`).bind(...scopeArgs),
    database.prepare(`SELECT *,${planVersion} AS ledger_version FROM client_monthly_retainers WHERE year=? ${scoped ? 'AND client_id=?' : ''} ORDER BY client_id,month`).bind(query.year,...scopeArgs),
    database.prepare(`SELECT * FROM client_ledger_imports ${scoped ? 'WHERE 0' : ''} ORDER BY imported_at DESC,import_key DESC LIMIT 1`),
    database.prepare(`SELECT * FROM client_ledger_descriptions ${scoped ? 'WHERE client_id=?' : ''}`).bind(...scopeArgs),
    database.prepare('SELECT id,name,prefix FROM categories'),
    database.prepare(hasTreasury ? "SELECT id,month,client_id FROM treasury_entries WHERE ledger_linked=1 AND kind='income'" : 'SELECT NULL AS id,NULL AS month,NULL AS client_id WHERE 0'),
  ]);
  const [clients, history, transactions, documents, planRows, imports, descriptions, categories, treasuryEntries] = results.map(result => result.rows as Row[]);
  const treasurySources = new Map(treasuryEntries.map(row=>[`treasury-payment:${s(row.id)}`,row]));
  const overrides=new Map(descriptions.map(row=>[storedLedgerDescriptionKey(row),row]));
  const categoryLabels=new Map(categories.map(row=>[n(row.id),row]));
  const entries: ClientLedgerEntry[] = history.map(row => ({ ...baseEntry(row, 'history'), date: s(row.date), year: n(row.reporting_year), category: s(row.category), description: s(row.description), debitCents: n(row.debit_cents), creditCents: n(row.credit_cents), sourceLabel: s(row.source_file) ? 'Imported workbook' : 'Opening balance', version: s(row.version), editable: true, isOpening: Boolean(row.is_opening), reference: s(row.reference), paymentMethod: s(row.payment_method), sourceSheet: s(row.source_sheet), sourceRow: row.source_row == null ? null : n(row.source_row) }));
  for (const row of transactions) {
    const type = s(row.type) as NonNullable<ClientLedgerEntry['transactionType']>;
    const treasury = s(row.source_key).startsWith('treasury-payment:');
    const treasurySource = treasurySources.get(s(row.source_key));
    // A treasury income reversal reduces the credit column while keeping its original
    // refund storage and net balance. Ordinary client refunds remain debit movements.
    const treasurySettlement = treasury && type === 'refund';
    const amount = toCents(row.amount) * n(row.ledger_sign ?? 1);
    const negativeCredit = amount < 0 && ['payment', 'credit'].includes(type);
    const description=s(row.ledger_description) || s(row.notes) || (treasurySettlement ? 'تسوية إيراد سالب من الخزنة' : ({charge: 'Account debit', payment: 'Client payment', credit: 'Credit adjustment', refund: 'Refund to client'})[type]);
    const defaultCategory=transactionLedgerCategory(row);
    entries.push({ ...baseEntry(row, 'transaction'), documentId: row.document_id == null ? null : n(row.document_id), date: s(row.transaction_date), year: Number(s(row.transaction_date).slice(0, 4)), category:defaultCategory, description, ...(treasury?resolvedLedgerDescription('transaction',row,description,overrides,defaultCategory):{}), ...(!scoped && treasurySource && n(treasurySource.client_id)===n(row.client_id) ? {treasuryEntryId:s(treasurySource.id),treasuryMonth:s(treasurySource.month)} : {}), debitCents: !treasurySettlement && ['charge', 'refund'].includes(type) ? amount : 0, creditCents: treasurySettlement ? -amount : ['payment', 'credit'].includes(type) ? amount : 0, sourceLabel: treasury ? (treasurySettlement ? 'تسوية' : 'Treasury receipt') : negativeCredit ? 'تسوية' : s(row.source_key).startsWith('invoice-payment:') ? 'Invoice payment' : 'Account movement', version: s(row.ledger_version), editable: !treasury, reference: s(row.reference), paymentMethod: s(row.payment_method), author: s(row.author), transactionType: type });
  }
  const invoices: ClientLedgerInvoice[] = [];
  for (const row of documents) {
    const linked = transactions.filter(t => n(t.document_id) === n(row.id));
    const paid = linked.filter(t => t.type === 'payment').reduce((sum, t) => sum + toCents(t.amount) * n(t.ledger_sign ?? 1), 0);
    const credited = linked.filter(t => t.type === 'credit').reduce((sum, t) => sum + toCents(t.amount) * n(t.ledger_sign ?? 1), 0);
    const refunded = linked.filter(t => t.type === 'refund').reduce((sum, t) => sum + toCents(t.amount) * n(t.ledger_sign ?? 1), 0);
    const total = toCents(row.total);
    const inferred = row.status === 'Paid' ? Math.max(0, total - paid - credited + refunded) : 0;
    invoices.push({ id: n(row.id), code: s(row.generated_code), clientId: n(row.client_id), date: s(row.date), currency: s(row.currency), totalCents: total, paidCents: paid + inferred, remainingCents: Math.max(0, total - paid - inferred - credited + refunded), status: s(row.status), excluded: Boolean(row.excluded) });
    if (!activeInvoice(row.status) || row.excluded) continue;
    const entry = { ...baseEntry(row, 'invoice'), documentId: n(row.id), date: s(row.date), year: Number(s(row.date).slice(0, 4)), ...resolvedLedgerDescription('invoice',row,invoiceLedgerDescription(row,categoryLabels.get(n(row.category_id))),overrides,'Invoice'), debitCents: total, sourceLabel: 'Invoice', reference: s(row.generated_code), author: s(row.created_by_name) };
    entries.push(entry);
    if (inferred) entries.push({ ...entry, key: `inferred-payment:${row.id}`, source: 'inferred-payment', sourceLabel: 'Paid invoice', debitCents: 0, creditCents: inferred, category: 'Payment', description: `Paid · ${entry.description}`, descriptionEditable:false, descriptionVersion:undefined, descriptionOverride:false, defaultDescription:undefined, categoryOverride:false, defaultCategory:undefined });
  }
  const plans: ClientLedgerPlan[] = planRows.map(row => ({clientId: n(row.client_id), year: n(row.year), month: n(row.month), amountCents: toCents(row.amount), status: s(row.status) as ClientLedgerPlan['status'], notes: s(row.notes), version: s(row.ledger_version)}));
  const currencies = [...new Set(['EGP', ...entries.map(entry => entry.currency), ...invoices.map(invoice => invoice.currency), query.currency])].sort();
  const accounts: ClientLedgerAccount[] = [];
  let selectedEntries: ClientLedgerEntry[] = [];
  for (const row of clients) {
    const clientId = n(row.id);
    const clientEntries = entries.filter(entry => entry.clientId === clientId && entry.currency === query.currency).sort(compareEntries);
    const before = clientEntries.filter(entry => period(entry, query) === 'before').reduce((sum, entry) => entry.isOpening ? entry.debitCents - entry.creditCents : sum + entry.debitCents - entry.creditCents, 0);
    const current = clientEntries.filter(entry => period(entry, query) === 'inside');
    let running = before;
    const withBalance = current.map(entry => ({...entry, balanceCents: running = entry.isOpening ? entry.debitCents - entry.creditCents : running + entry.debitCents - entry.creditCents}));
    const explicitOpening = current.find(entry => entry.isOpening);
    const opening = explicitOpening ? explicitOpening.debitCents - explicitOpening.creditCents : before;
    const debit = current.filter(entry => !entry.isOpening).reduce((sum, entry) => sum + entry.debitCents, 0);
    const credit = current.filter(entry => !entry.isOpening).reduce((sum, entry) => sum + entry.creditCents, 0);
    // Plans and profile fees are explicitly EGP, independent of the statement currency.
    const clientPlans = plans.filter(plan => plan.clientId === clientId && plan.status !== 'paused');
    const rawStatus = s(row.status ?? row.client_status);
    const baseMonthlyFeeCents = row.monthly_fee_cents == null ? toCents(row.client_fee) : n(row.monthly_fee_cents);
    const clientType = inferClientType(row.client_type,baseMonthlyFeeCents/100);
    const trialEnabled = n(row.trial_enabled) === 1;
    const postTrialMonthlyFee = row.post_trial_monthly_fee == null ? null : n(row.post_trial_monthly_fee);
    const currentFee = retainerFeeForMonth({clientType,startDate:s(row.start_date ?? row.client_start),monthlyFee:baseMonthlyFeeCents/100,trialEnabled,postTrialMonthlyFee},feeMonth);
    accounts.push({clientId, name: s(row.name), agencyKey: s(row.agency_key ?? row.client_agency) || 'fmg', status: (['active', 'inactive', 'hold', 'prospect', 'shoot'].includes(rawStatus) ? rawStatus : 'prospect') as LedgerClientStatus, activity: s(row.activity ?? row.client_activity), startDate: s(row.start_date ?? row.client_start), paymentSchedule: s(row.payment_schedule ?? row.client_schedule), monthlyFeeCents: clientType === "project" ? 0 : Math.round(currentFee*100), baseMonthlyFeeCents, clientType, trialEnabled, postTrialMonthlyFee, contractStatus: s(row.contract_status ?? row.client_contract), relationshipStage: s(row.relationship_stage ?? row.client_stage), notes: s(row.notes), profileVersion: n(row.version), directoryVersion:n(row.directory_version), imported: Boolean(row.imported), openingCents: opening, debitCents: debit, creditCents: credit, balanceCents: opening + debit - credit, annualPlanCents: clientPlans.reduce((sum, p) => sum + p.amountCents, 0), selectedPlanCents: clientPlans.filter(p => !query.month || p.month === query.month).reduce((sum, p) => sum + p.amountCents, 0), undatedCount: clientEntries.filter(e => !e.date && e.year === query.year).length, entryCount: current.length});
    if (clientId === query.clientId) selectedEntries = withBalance;
  }
  if (query.clientId !== null && !accounts.some(account => account.clientId === query.clientId)) throw new ClientLedgerError('Client not found.', 404);
  const imported = imports[0];
  const openingEntry = entries.find(entry => entry.clientId === query.clientId && entry.currency === query.currency && entry.year === query.year && entry.isOpening) ?? null;
  let notes: string[] = [];
  try { const parsed: unknown = JSON.parse(s(imported?.notes_json) || '[]'); if (Array.isArray(parsed)) notes = parsed.filter((note): note is string => typeof note === 'string'); } catch { /* Missing legacy audit notes do not affect balances. */ }
  return { ...query, currencies, accounts, entries: selectedEntries, openingEntry, invoices: invoices.filter(invoice => invoice.clientId === query.clientId && invoice.currency === query.currency).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id), plans: plans.filter(plan => query.clientId === null || plan.clientId === query.clientId), totals: accounts.reduce((sum, account) => ({openingCents: sum.openingCents + account.openingCents, debitCents: sum.debitCents + account.debitCents, creditCents: sum.creditCents + account.creditCents, balanceCents: sum.balanceCents + account.balanceCents, dueCents: sum.dueCents + Math.max(0, account.balanceCents), advanceCents: sum.advanceCents + Math.max(0, -account.balanceCents), annualPlanCents: sum.annualPlanCents + account.annualPlanCents, selectedPlanCents: sum.selectedPlanCents + account.selectedPlanCents}), {openingCents: 0, debitCents: 0, creditCents: 0, balanceCents: 0, dueCents: 0, advanceCents: 0, annualPlanCents: 0, selectedPlanCents: 0}), importInfo: imported ? {sourceFile: s(imported.source_file), importedAt: s(imported.imported_at), clients: n(imported.client_count), rows: n(imported.row_count), excludedInvoices: n(imported.excluded_count), notes} : null };
}

function guard(condition: string, ...args: unknown[]) {
  return database.prepare(`INSERT INTO client_ledger_guard(value) SELECT CASE WHEN ${condition} THEN 1 ELSE 0 END`).bind(...args);
}
async function runGuarded(statements: DatabaseStatement[]) {
  try { await database.batch([...statements, database.prepare('DELETE FROM client_ledger_guard')]); }
  catch (error) {
    if (/client_ledger_changed/.test(String(error))) throw new ClientLedgerError('This account changed while you were editing. Refresh it and try again.', 409);
    throw error;
  }
}

const sendVersion = z.object({id,createdAt:z.string(),code:z.string(),clientId:id,currency:z.string(),date:z.string(),total:z.number().finite(),updatedAt:z.string(),status:z.string(),excluded:z.number().int().min(0).max(1)});
/** Invoices are a single derived debit, never a second manual charge. */
export async function sendInvoiceToLedger(documentId: number, version: string, confirmExcluded = false) {
  await ensureClientLedger();
  let expected: z.infer<typeof sendVersion>;
  try { expected = sendVersion.parse(JSON.parse(version)); }
  catch { throw new ClientLedgerError('Refresh the invoice before sending it to the client account.',409); }
  if (expected.id !== documentId) throw new ClientLedgerError('The invoice changed. Refresh and try again.',409);
  const sql=invoiceLedgerSql();
  const invoice=await database.prepare(`SELECT d.*,${sql.excluded} AS excluded,${sql.posted} AS posted,${sql.version} AS ledger_version FROM documents d WHERE d.id=?`).bind(documentId).first<Row>();
  if (!invoice) throw new ClientLedgerError('Invoice not found.',404);
  if (invoice.type !== 'invoice') throw new ClientLedgerError('Only invoices can be sent to the client account.');
  const current=sendVersion.parse(JSON.parse(s(invoice.ledger_version)));
  const identityMatches=['id','createdAt','code','clientId','currency','date','total'].every(key=>current[key as keyof typeof current]===expected[key as keyof typeof expected]);
  if (!identityMatches) throw new ClientLedgerError('The invoice amount, client, or date changed. Refresh it before sending.',409);
  // A replay may have the pre-send status/version; it must still describe the same debit.
  if (invoice.posted) return;
  if (s(invoice.ledger_version) !== version) throw new ClientLedgerError('The invoice changed. Refresh it before sending.',409);
  if (invoice.excluded && !confirmExcluded) throw new ClientLedgerError('This invoice is excluded from the imported opening balances. Confirm that it is not already included before sending it.',409);
  if (!Number.isFinite(n(invoice.total)) || n(invoice.total)<=0) throw new ClientLedgerError('The invoice total must be greater than zero.');
  if (!/^[A-Z]{3}$/.test(s(invoice.currency)) || !/^\d{4}-\d{2}-\d{2}$/.test(s(invoice.date)) || Number.isNaN(Date.parse(s(invoice.date)+'T12:00:00Z')) || new Date(s(invoice.date)+'T12:00:00Z').toISOString().slice(0,10)!==invoice.date) throw new ClientLedgerError('Save a valid invoice date and currency before sending.');
  if (!await database.prepare('SELECT id FROM clients WHERE id=?').bind(invoice.client_id).first()) throw new ClientLedgerError('Client not found.',404);
  await runGuarded([
    guard(`EXISTS(SELECT 1 FROM documents d JOIN clients c ON c.id=d.client_id WHERE d.id=? AND d.type='invoice' AND d.created_at=? AND d.generated_code=? AND d.client_id=? AND d.currency=? AND d.date=? AND d.total=? AND (${sql.version}=? OR ${sql.posted}))`,documentId,expected.createdAt,expected.code,expected.clientId,expected.currency,expected.date,expected.total,version),
    database.prepare("DELETE FROM client_ledger_invoice_exclusions WHERE document_id=? AND document_created_at=?").bind(documentId,expected.createdAt),
    database.prepare("UPDATE documents SET status=CASE WHEN status IN ('Paid','Partially paid') THEN status ELSE 'Sent' END,updated_at=CASE WHEN status IN ('Sent','Approved','Paid','Partially paid') THEN updated_at ELSE CURRENT_TIMESTAMP END WHERE id=? AND type='invoice'").bind(documentId),
    reconcileInvoicePaymentStatement(documentId),
  ]);
}
const settledSql = `(SELECT COALESCE(SUM(CASE WHEN type IN ('payment','credit') THEN CAST(ROUND(amount*100) AS INTEGER)*ledger_sign WHEN type='refund' THEN -CAST(ROUND(amount*100) AS INTEGER)*ledger_sign ELSE 0 END),0) FROM client_financial_transactions WHERE document_id=documents.id)`;
function validSettlement(documentId: number) {
  return guard(`EXISTS(SELECT 1 FROM documents WHERE id=? AND ${settledSql}>=0 AND ${settledSql}<=CAST(ROUND(total*100) AS INTEGER))`, documentId);
}

export async function mutateClientLedger(input: ClientLedgerAction, session: Pick<AuthSession, 'userId'|'displayName'|'username'>) {
  const p = clientLedgerAction.parse(input);
  await ensureClientLedger();
  if ('clientId' in p && !await database.prepare('SELECT id FROM clients WHERE id=?').bind(p.clientId).first()) throw new ClientLedgerError('Client not found.', 404);
  if (p.action==='saveEntryDescription') {
    const row = p.source==='invoice'
      ? await database.prepare(`SELECT d.*,${invoiceLedgerSql().excluded} AS excluded FROM documents d WHERE d.id=?`).bind(p.id).first<Row>()
      : await database.prepare('SELECT * FROM client_financial_transactions WHERE id=?').bind(p.id).first<Row>();
    if (!row || n(row.client_id)!==p.clientId) throw new ClientLedgerError('Entry not found.',404);
    if (p.source==='invoice' ? row.type!=='invoice'||!activeInvoice(row.status)||Boolean(row.excluded) : !s(row.source_key).startsWith('treasury-payment:')) throw new ClientLedgerError('This entry does not support a separate account description.',403);
    const identity=ledgerDescriptionIdentity(p.source,row);
    const previous=await database.prepare(`SELECT description,category,version FROM client_ledger_descriptions WHERE ${ledgerDescriptionIdentityWhere}`).bind(...identity).first<Row>();
    const revision=n(previous?.version);
    if (ledgerDescriptionVersion(p.source,row,revision)!==p.version) throw new ClientLedgerError('This entry changed. Refresh it before saving the description.',409);
    const sourceGuard=ledgerDescriptionSourceGuard(p.source,row);
    await runGuarded([
      guard(sourceGuard.sql,...sourceGuard.args),
      guard(`COALESCE((SELECT version FROM client_ledger_descriptions WHERE ${ledgerDescriptionIdentityWhere}),0)=?`,...identity,revision),
      database.prepare(`INSERT INTO client_ledger_descriptions(source,source_id,source_identity,client_id,source_created_at,source_key,description,category,version)
        VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(source,source_id,source_identity,client_id,source_created_at,source_key)
        DO UPDATE SET description=excluded.description,category=excluded.category,version=client_ledger_descriptions.version+1`).bind(...identity,p.description,p.category===undefined?(previous?.category??null):p.category),
    ]);
    return;
  }
  if (p.action === 'saveProfile') {
    const client = await database.prepare('SELECT * FROM clients WHERE id=?').bind(p.clientId).first<Row>();
    if (!client) throw new ClientLedgerError('Client not found.',404);
    if (p.expectedDirectoryVersion !== undefined && p.expectedDirectoryVersion !== n(client.directory_version)) throw new ClientLedgerError('This client changed. Refresh before saving.',409);
    if (n(client.trial_enabled)===1 && (!clientTrialDates(p.startDate) || parseClientPaymentDay(p.paymentSchedule)===null)) throw new ClientLedgerError('A reviewed retainer needs a valid start date and monthly payment day.');
    const termsChanged = s(client.start_date)!==p.startDate || toCents(client.monthly_fee)!==p.monthlyFeeCents;
    await runGuarded([
      guard('EXISTS(SELECT 1 FROM clients WHERE id=? AND directory_version=?)',p.clientId,n(client.directory_version)),
      database.prepare('UPDATE clients SET start_date=?,payment_schedule=?,monthly_fee=?,trial_revision=trial_revision+?,trial_enabled_at=CASE WHEN trial_enabled=1 AND ?=1 THEN ? ELSE trial_enabled_at END,directory_version=directory_version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(p.startDate,p.paymentSchedule,p.monthlyFeeCents/100,termsChanged?1:0,termsChanged?1:0,new Date().toISOString(),p.clientId),
      guard('COALESCE((SELECT version FROM client_ledger_profiles WHERE client_id=?),0)=?', p.clientId, p.version),
      database.prepare(`INSERT INTO client_ledger_profiles(client_id,agency_key,status,activity,start_date,payment_schedule,monthly_fee_cents,contract_status,relationship_stage,notes,version)
        VALUES(?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(client_id) DO UPDATE SET agency_key=excluded.agency_key,status=excluded.status,activity=excluded.activity,start_date=excluded.start_date,payment_schedule=excluded.payment_schedule,monthly_fee_cents=excluded.monthly_fee_cents,contract_status=excluded.contract_status,relationship_stage=excluded.relationship_stage,notes=excluded.notes,version=client_ledger_profiles.version+1,updated_at=CURRENT_TIMESTAMP`).bind(p.clientId,p.agencyKey,p.status,p.activity,p.startDate,p.paymentSchedule,p.monthlyFeeCents,p.contractStatus,p.relationshipStage,p.notes),
    ]);
    return;
  }
  if (p.action === 'saveHistory') {
    const old = await database.prepare('SELECT * FROM client_ledger_history WHERE id=?').bind(p.id).first<Row>();
    if (!old) throw new ClientLedgerError('Entry not found.', 404);
    if (n(old.client_id) !== p.clientId || Boolean(old.is_opening) !== p.isOpening) throw new ClientLedgerError('The client and opening-balance type cannot be changed here.');
    if (p.isOpening && !p.date.endsWith('-01-01')) throw new ClientLedgerError('Opening balances must be dated January 1.');
    await runGuarded([
      guard('EXISTS(SELECT 1 FROM client_ledger_history WHERE id=? AND CAST(version AS TEXT)=?)',p.id,p.version),
      database.prepare(`UPDATE client_ledger_history SET date=?,reporting_year=?,category=?,description=?,debit_cents=?,credit_cents=?,reference=?,payment_method=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(p.date,p.date ? Number(p.date.slice(0,4)) : old.reporting_year,p.category,p.description,p.debitCents,p.creditCents,p.reference,p.paymentMethod,p.id),
    ]);
    return;
  }
  if (p.action === 'saveOpening') {
    if (!p.date.endsWith('-01-01')) throw new ClientLedgerError('Opening balances must be dated January 1.');
    const key = `opening:${p.clientId}:${p.currency}:${p.date.slice(0,4)}`;
    const existing = await database.prepare('SELECT id,version FROM client_ledger_history WHERE client_id=? AND currency=? AND reporting_year=? AND is_opening=1 ORDER BY id LIMIT 1').bind(p.clientId,p.currency,Number(p.date.slice(0,4))).first<Row>();
    if ((existing ? s(existing.version) : '') !== p.version) throw new ClientLedgerError('The opening balance changed. Refresh and try again.',409);
    const statements = [guard(`COALESCE((SELECT CAST(version AS TEXT) FROM client_ledger_history WHERE client_id=? AND currency=? AND reporting_year=? AND is_opening=1 ORDER BY id LIMIT 1),'')=?`,p.clientId,p.currency,Number(p.date.slice(0,4)),p.version)];
    if (existing) statements.push(database.prepare('UPDATE client_ledger_history SET date=?,debit_cents=?,credit_cents=0,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(p.date,p.amountCents,existing.id));
    else statements.push(database.prepare(`INSERT INTO client_ledger_history(client_id,date,reporting_year,currency,description,debit_cents,is_opening,source_key) VALUES(?,?,?,?,'Opening balance',?,1,?)`).bind(p.clientId,p.date,Number(p.date.slice(0,4)),p.currency,p.amountCents,key));
    await runGuarded(statements);
    return;
  }
  if (p.action === 'savePlan' || p.action === 'deletePlan') {
    const args = [p.clientId,p.year,p.month];
    const statements = [guard(`COALESCE((SELECT ${planVersion} FROM client_monthly_retainers WHERE client_id=? AND year=? AND month=?),'')=?`,...args,p.version)];
    if (p.action === 'deletePlan') {
      if (!p.version) throw new ClientLedgerError('Plan not found.',404);
      statements.push(await archiveStatement('client_monthly_retainers','client_id=? AND year=? AND month=?',args,session),database.prepare('DELETE FROM client_monthly_retainers WHERE client_id=? AND year=? AND month=?').bind(...args));
    } else statements.push(database.prepare(`INSERT INTO client_monthly_retainers(client_id,year,month,amount,status,notes) VALUES(?,?,?,?,?,?) ON CONFLICT(client_id,year,month) DO UPDATE SET amount=excluded.amount,status=excluded.status,notes=excluded.notes,updated_at=CURRENT_TIMESTAMP`).bind(...args,p.amountCents/100,p.status,p.notes));
    await runGuarded(statements);
    return;
  }
  if (p.action === 'includeInvoice') {
    const invoice = await database.prepare("SELECT id,created_at FROM documents WHERE id=? AND type='invoice'").bind(p.id).first<Row>();
    if (!invoice) throw new ClientLedgerError('Invoice not found.',404);
    await runGuarded([guard("EXISTS(SELECT 1 FROM documents WHERE id=? AND created_at=? AND type='invoice')",p.id,invoice.created_at),p.include ? database.prepare('DELETE FROM client_ledger_invoice_exclusions WHERE document_id=? AND document_created_at=?').bind(p.id,invoice.created_at) : database.prepare("INSERT OR IGNORE INTO client_ledger_invoice_exclusions(document_id,document_created_at,reason) VALUES(?,?,'Excluded by Finance')").bind(p.id,invoice.created_at)]);
    return;
  }
  if (p.action === 'deleteEntry' && p.source === 'history') {
    await runGuarded([guard('EXISTS(SELECT 1 FROM client_ledger_history WHERE id=? AND CAST(version AS TEXT)=?)',p.id,p.version),await archiveStatement('client_ledger_history','id=?',[p.id],session),database.prepare('DELETE FROM client_ledger_history WHERE id=?').bind(p.id)]);
    return;
  }
  const old = p.id ? await database.prepare(`SELECT *,${transactionVersion()} AS ledger_version FROM client_financial_transactions WHERE id=?`).bind(p.id).first<Row>() : null;
  if (p.id && !old) throw new ClientLedgerError('Entry not found.',404);
  if (old && s(old.source_key).startsWith('treasury-payment:')) throw new ClientLedgerError('Edit this receipt from Treasury so both accounts stay synchronized.',403);
  if (old && p.action === 'saveTransaction' && s(old.source_key).startsWith('invoice-payment:') && (p.clientId !== n(old.client_id) || p.documentId !== (old.document_id == null ? null : n(old.document_id)) || p.currency !== old.currency || p.type !== old.type)) throw new ClientLedgerError('An invoice payment must keep its original client, invoice, currency, and payment type.');
  const statements: DatabaseStatement[] = [];
  const oldDocument = old?.document_id == null ? null : n(old.document_id);
  if (old) statements.push(guard(`EXISTS(SELECT 1 FROM client_financial_transactions WHERE id=? AND ${transactionVersion()}=?)`,p.id,p.version ?? ''));
  if (p.action === 'deleteEntry') {
    statements.push(await archiveStatement('client_financial_transactions','id=?',[p.id],session),database.prepare('DELETE FROM client_financial_transactions WHERE id=?').bind(p.id));
    if (oldDocument) statements.push(validSettlement(oldDocument),reconcileInvoicePaymentStatement(oldDocument));
    await runGuarded(statements);
    return;
  }
  if (p.action !== 'saveTransaction') return;
  if (p.type === 'charge' && p.documentId !== null) throw new ClientLedgerError('Manual debits must not duplicate a linked invoice.');
  if (p.documentId !== null) {
    const doc = await database.prepare("SELECT * FROM documents WHERE id=? AND type='invoice'").bind(p.documentId).first<Row>();
    if (!doc || n(doc.client_id) !== p.clientId || doc.currency !== p.currency || !activeInvoice(doc.status)) throw new ClientLedgerError('Choose a sent or approved invoice for the same client and currency.');
    statements.push(guard("EXISTS(SELECT 1 FROM documents WHERE id=? AND type='invoice' AND client_id=? AND currency=? AND status IN ('Sent','Approved','Paid','Partially paid'))",p.documentId,p.clientId,p.currency));
  }
  if (old) statements.push(database.prepare(`UPDATE client_financial_transactions SET client_id=?,document_id=?,type=?,amount=?,ledger_sign=?,currency=?,transaction_date=?,payment_method=?,reference=?,notes=?,ledger_description=?,ledger_category=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(p.clientId,p.documentId,p.type,Math.abs(p.amountCents)/100,p.amountCents<0?-1:1,p.currency,p.date,p.paymentMethod,p.reference,p.description,p.description,p.category,p.id));
  else {
    const key = `client-ledger:${p.requestId}`;
    const duplicate = await database.prepare('SELECT * FROM client_financial_transactions WHERE source_key=?').bind(key).first<Row>();
    const args = [p.clientId,p.documentId,p.type,Math.abs(p.amountCents)/100,p.amountCents<0?-1:1,p.currency,p.date,p.paymentMethod,p.reference,p.description,p.description,p.category];
    const same = 'client_id=? AND document_id IS ? AND type=? AND amount=? AND ledger_sign=? AND currency=? AND transaction_date=? AND payment_method=? AND reference=? AND notes=? AND ledger_description=? AND ledger_category=?';
    if (duplicate) {
      if (!await database.prepare(`SELECT 1 FROM client_financial_transactions WHERE source_key=? AND ${same}`).bind(key,...args).first()) throw new ClientLedgerError('This request was already used for a different receipt.',409);
      return;
    }
    statements.push(guard(`NOT EXISTS(SELECT 1 FROM client_financial_transactions WHERE source_key=?) OR EXISTS(SELECT 1 FROM client_financial_transactions WHERE source_key=? AND ${same})`,key,key,...args));
    statements.push(database.prepare(`INSERT INTO client_financial_transactions(client_id,document_id,type,amount,ledger_sign,currency,transaction_date,payment_method,reference,notes,ledger_description,ledger_category,source_key,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_key) WHERE source_key<>'' DO NOTHING`).bind(...args,key,session.userId));
  }
  for (const docId of new Set([oldDocument,p.documentId].filter((value): value is number => value !== null))) statements.push(validSettlement(docId),reconcileInvoicePaymentStatement(docId));
  await runGuarded(statements);
}
