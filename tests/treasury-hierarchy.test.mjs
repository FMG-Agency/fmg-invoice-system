import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile} from 'node:fs/promises';

test('Category hierarchy migrates existing treasury entries without changing money or assigning guessed expense details',async()=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 await mkdir('work',{recursive:true});
 await build({stdin:{contents:"export {treasuryState} from './app/lib/treasury';export {database} from './app/lib/database';",resolveDir:process.cwd()},outfile:'work/treasury-hierarchy-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
 const {treasuryState,database:db}=await import('../work/treasury-hierarchy-test.mjs');
 await db.batch([
  db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),
  db.prepare("INSERT INTO clients VALUES(1,'Historical client','Historical client')"),
  db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY)'),
  db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,client_id INTEGER)'),
  db.prepare('CREATE TABLE treasury_months(month TEXT PRIMARY KEY,opening_cents INTEGER,opening_set INTEGER,version INTEGER)'),
  db.prepare("INSERT INTO treasury_months VALUES('2026-12',100000,1,7)"),
  db.prepare('CREATE TABLE treasury_categories(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,name TEXT COLLATE NOCASE,UNIQUE(kind,name))'),
  db.prepare("INSERT INTO treasury_categories VALUES(1,'income','عملاء'),(2,'income','عملاء بروجيكت / تصوير'),(3,'expense','مصروفات عامة'),(4,'expense','مكتب')"),
  db.prepare('CREATE TABLE treasury_entries(id TEXT PRIMARY KEY,month TEXT,date TEXT,kind TEXT,category_id INTEGER,method_id INTEGER,amount_cents INTEGER,description TEXT,party TEXT,reference TEXT,client_id INTEGER,work_order_id INTEGER,author TEXT,created_at TEXT,updated_at TEXT)'),
  ...[1,2,3,4].map(id=>db.prepare("INSERT INTO treasury_entries VALUES(?, '2026-12','2026-12-02',?, ?,1,1000,'Existing','','',?,NULL,'Admin','2026-12-02','2026-12-02')").bind('legacy-'+id,id<3?'income':'expense',id,id<3?1:null)),
 ]);
 const state=await treasuryState('2026-12');
 assert.equal(state.version,7);assert.equal(state.openingCents,100000);assert.equal(state.closingCents,100000);assert.equal(state.entries.length,4);
 const byId=id=>state.entries.find(e=>e.id==='legacy-'+id);
 assert.equal(byId(1).subcategoryName,'عملاء');assert.equal(byId(2).categoryName,'انتاج');assert.equal(byId(2).subcategoryName,'عملاء ( Project )');
 assert.equal(byId(1).clientId,1);assert.equal(byId(2).clientId,1);
 assert.equal(byId(3).subcategoryName,'عام');assert.equal(byId(4).subcategoryName,'عام','Do not classify old office expenses as buffet just because it is first');
 for(const e of state.entries){assert.equal(e.amountCents,1000);assert.equal(e.date,'2026-12-02');assert.equal(e.description,'Existing');assert.equal(Boolean(e.postToClientAccount),false,'Historical rows stay unlinked during additive migration');}
 assert.ok((await db.prepare('SELECT income_sign FROM treasury_entries').all()).results.every(e=>e.income_sign===1),'Existing entries receive a positive sign without changing stored amounts');
 assert.ok((await db.prepare('SELECT expense_sign FROM treasury_entries').all()).results.every(e=>e.expense_sign===1),'Historical expenses keep their existing positive sign');
 assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM client_financial_transactions').first()).count,0,'The migration must not repost historical treasury income as credits');
 // A new root stays empty until its owner explicitly adds a child.
 await db.prepare("INSERT INTO treasury_categories(kind,name) VALUES('expense','New parent')").run();
 const again=await treasuryState('2026-12');const newParent=again.categories.find(c=>c.name==='New parent');
 assert.equal(again.subcategories.filter(c=>c.categoryId===newParent.id).length,0);assert.equal(again.subcategories.length,state.subcategories.length);
 const template=JSON.parse(await readFile('app/data/treasury-categories.json','utf8'));
 assert.equal(template.groups.reduce((n,g)=>n+g.children.length,0),30);
 assert.ok(!template.groups.some(g=>g.name==='أخرى'),'Unclassified sheet rows are excluded as requested');
 for(const g of template.groups){const root=state.categories.find(c=>c.kind===g.kind&&c.name===g.name);assert.ok(root);for(const child of g.children)assert.ok(state.subcategories.some(c=>c.categoryId===root.id&&c.name===child));}
});

test('Expense sign migration preserves an existing signed-income cashbook and its client receipts',async()=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 await mkdir('work',{recursive:true});
 await build({stdin:{contents:"export {treasuryState} from './app/lib/treasury';export {database} from './app/lib/database';export {ensureClientAccountsDatabase} from './app/lib/client-accounts';",resolveDir:process.cwd()},outfile:'work/treasury-expense-migration-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
 const {treasuryState,database:db,ensureClientAccountsDatabase}=await import('../work/treasury-expense-migration-test.mjs');
 await db.batch([
  db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT)'),
  db.prepare("INSERT INTO clients VALUES(1,'Signed client','Signed client')"),
  db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY)'),
  db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,client_id INTEGER)'),
  db.prepare('CREATE TABLE treasury_months(month TEXT PRIMARY KEY,opening_cents INTEGER,opening_set INTEGER,version INTEGER)'),
  db.prepare("INSERT INTO treasury_months VALUES('2027-01',100000,1,12)"),
  db.prepare('CREATE TABLE treasury_categories(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,name TEXT COLLATE NOCASE,UNIQUE(kind,name))'),
  db.prepare("INSERT INTO treasury_categories VALUES(1,'income','Legacy income'),(2,'expense','Legacy expense')"),
  db.prepare('CREATE TABLE treasury_methods(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL UNIQUE COLLATE NOCASE)'),
  db.prepare("INSERT INTO treasury_methods VALUES(1,'InstaPay')"),
  db.prepare("CREATE TABLE treasury_entries(id TEXT PRIMARY KEY,month TEXT,date TEXT,kind TEXT CHECK(kind IN ('income','expense')),category_id INTEGER,method_id INTEGER,amount_cents INTEGER CHECK(amount_cents>0),description TEXT,party TEXT,reference TEXT,client_id INTEGER,work_order_id INTEGER,author TEXT,created_at TEXT,updated_at TEXT,income_sign INTEGER NOT NULL DEFAULT 1 CHECK(income_sign IN(-1,1) AND(kind='income' OR income_sign=1)),ledger_linked INTEGER NOT NULL DEFAULT 0)"),
  db.prepare("INSERT INTO treasury_entries VALUES('positive','2027-01','2027-01-02','income',1,1,10000,'Existing positive','','',1,NULL,'Admin','2027-01-02','2027-01-02',1,1)"),
  db.prepare("INSERT INTO treasury_entries VALUES('negative','2027-01','2027-01-03','income',1,1,5000,'Existing negative','','',1,NULL,'Admin','2027-01-03','2027-01-03',-1,1)"),
  db.prepare("INSERT INTO treasury_entries VALUES('expense','2027-01','2027-01-04','expense',2,1,2000,'Existing expense','','',NULL,NULL,'Admin','2027-01-04','2027-01-04',1,0)"),
 ]);
 await ensureClientAccountsDatabase();
 await db.batch([
  db.prepare("INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,source_key) VALUES(1,'payment',100,'EGP','2027-01-02','treasury-payment:positive')"),
  db.prepare("INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,source_key) VALUES(1,'refund',50,'EGP','2027-01-03','treasury-payment:negative')"),
 ]);
 const priorRows=(await db.prepare('SELECT * FROM treasury_entries ORDER BY id').all()).results;
 const priorReceipts=(await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results;
 const state=await treasuryState('2027-01');
 assert.equal(state.version,12);assert.equal(state.openingCents,100000);assert.equal(state.incomeCents,5000);assert.equal(state.expenseCents,2000);assert.equal(state.closingCents,103000);
 assert.deepEqual(state.entries.map(e=>e.amountCents),[10000,-5000,2000]);assert.deepEqual(state.entries.map(e=>e.balanceCents),[110000,105000,103000]);
 const afterRows=(await db.prepare('SELECT * FROM treasury_entries ORDER BY id').all()).results;
 for(const row of priorRows){const current=afterRows.find(e=>e.id===row.id);for(const [key,value] of Object.entries(row))assert.deepEqual(current[key],value,`${row.id}.${key} must not change`);assert.equal(current.expense_sign,1);}
 assert.deepEqual((await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results,priorReceipts,'Migration never reposts or reverses old linked receipts');
 assert.equal((await treasuryState('2027-02')).previousClosingCents,103000);
 assert.deepEqual(await treasuryState('2027-01'),state,'Repeated setup is idempotent');
 await db.prepare("UPDATE treasury_entries SET expense_sign=-1 WHERE id='expense'").run();
 const corrected=await treasuryState('2027-01');assert.equal(corrected.expenseCents,-2000);assert.equal(corrected.closingCents,107000);assert.equal(corrected.balances.find(b=>b.methodId===1).expenseCents,-2000);
 assert.deepEqual((await db.prepare('SELECT * FROM client_financial_transactions ORDER BY id').all()).results,priorReceipts,'An expense sign cannot affect client receipts');
});
