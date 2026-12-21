import { database } from './database';
import categoryTemplate from '../data/treasury-categories.json';
import { ensureClientAccountsDatabase } from './client-accounts';

export type TreasuryKind = 'income' | 'expense';
export type TreasuryCategory = {id:number;kind:TreasuryKind;name:string};
export type TreasurySubcategory = {id:number;categoryId:number;name:string};
export type TreasuryMethod = {id:number;name:string};
export type TreasuryEntry = {id:string;month:string;date:string;kind:TreasuryKind;categoryId:number;categoryName:string;subcategoryId:number|null;subcategoryName:string;methodId:number;methodName:string;amountCents:number;description:string;party:string;reference:string;clientId:number|null;workOrderId:number|null;author:string;createdAt:string;balanceCents:number;postToClientAccount?:boolean};
export type TreasuryState = {month:string;version:number;openingSet:boolean;openingCents:number;incomeCents:number;expenseCents:number;closingCents:number;previousMonth:string;previousClosingCents:number|null;entries:TreasuryEntry[];categories:TreasuryCategory[];subcategories:TreasurySubcategory[];methods:TreasuryMethod[];clients:{id:number;name:string}[];orders:{id:number;clientId:number;name:string}[]};
let ready:Promise<void>|null=null;
export async function ensureTreasury() {
  ready ??= setupTreasury();
  try { await ready; } catch(e) {ready=null;throw e;}
}
async function setupTreasury() {
  await ensureClientAccountsDatabase();
  await database.batch([
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_months(month TEXT PRIMARY KEY,opening_cents INTEGER NOT NULL DEFAULT 0,opening_set INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 0)`),
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_categories(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL CHECK(kind IN ('income','expense')),name TEXT NOT NULL COLLATE NOCASE,UNIQUE(kind,name))`),
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_subcategories(id INTEGER PRIMARY KEY AUTOINCREMENT,category_id INTEGER NOT NULL REFERENCES treasury_categories(id),name TEXT NOT NULL COLLATE NOCASE,UNIQUE(category_id,name))`),
    database.prepare('CREATE TABLE IF NOT EXISTS treasury_migrations(name TEXT PRIMARY KEY)'),
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_methods(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL UNIQUE COLLATE NOCASE)`),
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_entries(id TEXT PRIMARY KEY,month TEXT NOT NULL REFERENCES treasury_months(month),date TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('income','expense')),category_id INTEGER NOT NULL REFERENCES treasury_categories(id),method_id INTEGER NOT NULL REFERENCES treasury_methods(id),amount_cents INTEGER NOT NULL CHECK(amount_cents>0),description TEXT NOT NULL,party TEXT NOT NULL DEFAULT '',reference TEXT NOT NULL DEFAULT '',client_id INTEGER,work_order_id INTEGER,author TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    database.prepare('CREATE INDEX IF NOT EXISTS treasury_month_date ON treasury_entries(month,date,created_at,id)'),
    database.prepare(`CREATE TABLE IF NOT EXISTS treasury_guard(value INTEGER CONSTRAINT treasury_changed CHECK(value=1))`),
    database.prepare(`INSERT OR IGNORE INTO treasury_methods(name) VALUES ('كاش'),('InstaPay'),('تحويل بنكي'),('محفظة إلكترونية')`),
  ]);
  const columns=await database.prepare('PRAGMA table_info(treasury_entries)').all<{name:string}>();
  if(!columns.results.some(c=>c.name==='ledger_linked')) {
    try {await database.prepare('ALTER TABLE treasury_entries ADD COLUMN ledger_linked INTEGER NOT NULL DEFAULT 0').run();}
    catch(e){if(!/duplicate column name/i.test(String(e)))throw e;}
  }
  if(!columns.results.some(c=>c.name==='subcategory_id')){
    try {await database.prepare('ALTER TABLE treasury_entries ADD COLUMN subcategory_id INTEGER REFERENCES treasury_subcategories(id)').run();}
    catch(e){if(!/duplicate column name/i.test(String(e)))throw e;}
  }
  // One-time additive migration. Keep all existing entry IDs, money, dates and custom categories.
  const pending="NOT EXISTS(SELECT 1 FROM treasury_migrations WHERE name='category-hierarchy-v1')";
  const statements=[database.prepare(`UPDATE treasury_categories SET name='انتاج' WHERE kind='income' AND name='عملاء بروجيكت / تصوير' AND NOT EXISTS(SELECT 1 FROM treasury_categories WHERE kind='income' AND name='انتاج') AND ${pending}`)];
  for(const group of categoryTemplate.groups){
    statements.push(database.prepare(`INSERT OR IGNORE INTO treasury_categories(kind,name) SELECT ?,? WHERE ${pending}`).bind(group.kind,group.name));
    for(const child of group.children)statements.push(database.prepare(`INSERT OR IGNORE INTO treasury_subcategories(category_id,name) SELECT id,? FROM treasury_categories WHERE kind=? AND name=? AND ${pending}`).bind(child,group.kind,group.name));
  }
  statements.push(database.prepare(`INSERT OR IGNORE INTO treasury_subcategories(category_id,name) SELECT c.id,'عام' FROM treasury_categories c WHERE (NOT EXISTS(SELECT 1 FROM treasury_subcategories s WHERE s.category_id=c.id) OR (EXISTS(SELECT 1 FROM treasury_entries e WHERE e.category_id=c.id AND e.subcategory_id IS NULL) AND NOT(c.kind='income' AND c.name IN ('عملاء','انتاج')))) AND ${pending}`));
  statements.push(database.prepare(`UPDATE treasury_entries SET subcategory_id=(SELECT s.id FROM treasury_subcategories s JOIN treasury_categories c ON c.id=s.category_id WHERE s.category_id=treasury_entries.category_id AND s.name=CASE WHEN c.kind='income' AND c.name='عملاء' THEN 'عملاء' WHEN c.kind='income' AND c.name='انتاج' THEN 'عملاء ( Project )' ELSE 'عام' END LIMIT 1) WHERE subcategory_id IS NULL AND ${pending}`));
  statements.push(database.prepare("INSERT OR IGNORE INTO treasury_migrations(name) VALUES ('category-hierarchy-v1')"));
  await database.batch(statements);
}
export function previousMonth(month:string) { const [y,m]=month.split('-').map(Number);return new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,7); }
export function calculateTreasury(opening:number,entries:Omit<TreasuryEntry,'balanceCents'>[]) {
  let balance=opening,income=0,expense=0;
  const rows=entries.map(e=>{if(e.kind==='income'){income+=e.amountCents;balance+=e.amountCents;}else{expense+=e.amountCents;balance-=e.amountCents;}return {...e,balanceCents:balance};});
  return {entries:rows,incomeCents:income,expenseCents:expense,closingCents:balance};
}
export async function treasuryState(month:string):Promise<TreasuryState> {
  await ensureTreasury();
  const prior=previousMonth(month);
  // One transaction keeps the version, opening and entries from the same snapshot.
  const results=await database.batch([
    database.prepare('SELECT opening_cents AS openingCents,opening_set AS openingSet,version FROM treasury_months WHERE month=?').bind(month),
    database.prepare(`SELECT e.id,e.month,e.date,e.kind,e.category_id AS categoryId,c.name AS categoryName,e.subcategory_id AS subcategoryId,COALESCE(s.name,'') AS subcategoryName,e.method_id AS methodId,m.name AS methodName,e.amount_cents AS amountCents,e.description,e.party,e.reference,e.client_id AS clientId,e.work_order_id AS workOrderId,e.author,e.created_at AS createdAt,e.ledger_linked AS postToClientAccount FROM treasury_entries e JOIN treasury_categories c ON c.id=e.category_id LEFT JOIN treasury_subcategories s ON s.id=e.subcategory_id AND s.category_id=e.category_id JOIN treasury_methods m ON m.id=e.method_id WHERE e.month=? ORDER BY e.date,e.created_at,e.rowid`).bind(month),
    database.prepare(`SELECT opening_cents+COALESCE((SELECT SUM(CASE kind WHEN 'income' THEN amount_cents ELSE -amount_cents END) FROM treasury_entries WHERE month=?),0) AS closing FROM treasury_months WHERE month=? AND opening_set=1`).bind(prior,prior),
    database.prepare('SELECT id,kind,name FROM treasury_categories ORDER BY id'),
    database.prepare('SELECT id,name FROM treasury_methods ORDER BY id'),
    database.prepare("SELECT id,COALESCE(NULLIF(company_name,''),name) AS name FROM clients ORDER BY name"),
    database.prepare("SELECT w.id,w.client_id AS clientId,COALESCE(NULLIF(c.company_name,''),c.name) AS name FROM production_work_orders w JOIN clients c ON c.id=w.client_id ORDER BY w.id DESC"),
    database.prepare('SELECT id,category_id AS categoryId,name FROM treasury_subcategories ORDER BY id'),
  ]);
  const row=results[0].rows[0];const opening=Number(row?.openingCents || 0);
  return {month,version:Number(row?.version||0),openingSet:Boolean(row?.openingSet),openingCents:opening,...calculateTreasury(opening,results[1].rows as unknown as Omit<TreasuryEntry,'balanceCents'>[]),previousMonth:prior,previousClosingCents:results[2].rows.length?Number(results[2].rows[0].closing):null,categories:results[3].rows as unknown as TreasuryCategory[],subcategories:results[7].rows as unknown as TreasurySubcategory[],methods:results[4].rows as unknown as TreasuryMethod[],clients:results[5].rows as unknown as TreasuryState['clients'],orders:results[6].rows as unknown as TreasuryState['orders']};
}
