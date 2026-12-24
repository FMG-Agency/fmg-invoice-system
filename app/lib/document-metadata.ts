import { database } from "./database";

export async function ensureDocumentMetadata() {
  await database.prepare("CREATE TABLE IF NOT EXISTS reusable_document_serials (category_id INTEGER NOT NULL, serial INTEGER NOT NULL, PRIMARY KEY(category_id, serial))").run();
  await database.prepare("CREATE TABLE IF NOT EXISTS deleted_document_history (id INTEGER PRIMARY KEY, generated_code TEXT NOT NULL UNIQUE, snapshot_json TEXT NOT NULL, deleted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await database.prepare("CREATE TABLE IF NOT EXISTS quotation_counters (category_id INTEGER PRIMARY KEY, counter INTEGER NOT NULL DEFAULT 0)").run();
  await database.prepare("CREATE TABLE IF NOT EXISTS reusable_quotation_serials (category_id INTEGER NOT NULL, serial INTEGER NOT NULL, PRIMARY KEY(category_id, serial))").run();
  await database.prepare("CREATE TABLE IF NOT EXISTS work_order_counters (id INTEGER PRIMARY KEY CHECK(id = 1), counter INTEGER NOT NULL DEFAULT 0)").run();
  await database.prepare("CREATE TABLE IF NOT EXISTS reusable_work_order_serials (serial INTEGER PRIMARY KEY)").run();
  const columns = await database.prepare("PRAGMA table_info(documents)").all<{ name: string }>();
  for (const [name, definition] of [["source_quotation_id", "INTEGER"], ["created_by_user_id", "INTEGER"], ["created_by_name", "TEXT NOT NULL DEFAULT ''"]]) {
    if (columns.results.some((column) => column.name === name)) continue;
    try {
      await database.prepare(`ALTER TABLE documents ADD COLUMN ${name} ${definition}`).run();
    } catch (error) {
      if (!/duplicate column name/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
  await database.prepare("CREATE UNIQUE INDEX IF NOT EXISTS documents_source_quotation ON documents(source_quotation_id) WHERE source_quotation_id IS NOT NULL").run();
}

// Work orders have their own sequence. Creating one must not reserve an invoice
// number; that number is allocated only when Convert to invoice is requested.
export async function reserveWorkOrderNumber() {
  const reused = await database.prepare(`DELETE FROM reusable_work_order_serials
    WHERE serial = (SELECT MIN(serial) FROM reusable_work_order_serials
      WHERE NOT EXISTS (SELECT 1 FROM production_work_orders WHERE id = serial))
    RETURNING serial`).first<{ serial: number }>();
  if (reused) return reused.serial;
  const sequence = await database.prepare(`INSERT INTO work_order_counters (id, counter)
    VALUES (1, MAX(COALESCE((SELECT MAX(id) FROM production_work_orders), 0),
      COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'production_work_orders'), 0)) + 1)
    ON CONFLICT(id) DO UPDATE SET counter = MAX(work_order_counters.counter,
      COALESCE((SELECT MAX(id) FROM production_work_orders), 0),
      COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'production_work_orders'), 0)) + 1
    RETURNING counter`).first<{ counter: number }>();
  if (!sequence) throw new Error("Could not allocate a work-order number.");
  return sequence.counter;
}

async function takeReusableSerial(categoryId: number) {
  const row = await database.prepare("DELETE FROM reusable_document_serials WHERE category_id = ? AND serial = (SELECT MIN(serial) FROM reusable_document_serials WHERE category_id = ?) RETURNING serial").bind(categoryId, categoryId).first<{serial:number}>();
  return row?.serial ?? null;
}
export async function reserveDocumentNumber(categoryId: number, type: "invoice" | "quotation" = "invoice") {
  if (type === "quotation") {
    const category = await database.prepare("SELECT prefix FROM categories WHERE id=?").bind(categoryId).first<{prefix:string}>();
    if (!category) return null;
    const reused = await database.prepare("DELETE FROM reusable_quotation_serials WHERE category_id=? AND serial=(SELECT MIN(serial) FROM reusable_quotation_serials WHERE category_id=?) RETURNING serial").bind(categoryId,categoryId).first<{serial:number}>();
    if(reused) return {prefix:`Q${category.prefix}`,counter:reused.serial};
    const sequence = await database.prepare("INSERT INTO quotation_counters(category_id,counter) VALUES (?,1) ON CONFLICT(category_id) DO UPDATE SET counter=counter+1 RETURNING counter").bind(categoryId).first<{counter:number}>();
    return {prefix: `Q${category.prefix}`, counter: sequence!.counter};
  }
  const reused = await takeReusableSerial(categoryId);
  if (reused !== null) {
    const category = await database.prepare("SELECT prefix FROM categories WHERE id = ?").bind(categoryId).first<{prefix:string}>();
    return category ? {...category, counter: reused} : null;
  }
  return database.prepare("UPDATE categories SET counter = counter + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING prefix, counter").bind(categoryId).first<{prefix:string;counter:number}>();
}
// Run in the same write batch as deletion. Invoice and work-order numbers are independent.
export function releaseDocumentSerial(categoryId: number, serial: number) {
  return database.prepare(`INSERT OR IGNORE INTO reusable_document_serials (category_id, serial)
    SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM documents d JOIN categories c ON c.id=d.category_id
      WHERE (d.type='invoice' OR d.generated_code NOT GLOB ('*-Q' || c.prefix || '[0-9]*')) AND d.category_id=? AND CAST(SUBSTR(d.generated_code, LENGTH(RTRIM(d.generated_code, '0123456789')) + 1) AS INTEGER)=?)`).bind(categoryId,serial,categoryId,serial);
}

export function releaseWorkOrderNumber(serial: number) {
  return database.prepare(`INSERT OR IGNORE INTO reusable_work_order_serials (serial)
    SELECT ? WHERE NOT EXISTS (SELECT 1 FROM production_work_orders WHERE id = ?)`).bind(serial, serial);
}

export function releaseQuotationSerial(categoryId:number,serial:number) {
  return database.prepare("INSERT OR IGNORE INTO reusable_quotation_serials(category_id,serial) VALUES (?,?)").bind(categoryId,serial);
}
