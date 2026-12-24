import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import test from 'node:test';
import {build} from 'esbuild';

test('legacy counters remain intact while work-order and invoice allocation/reuse become independent', async () => {
  process.env.TURSO_DATABASE_URL='file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work',{recursive:true});
  await build({
    stdin:{contents:"export * from './app/lib/document-metadata'; export {database} from './app/lib/database';",resolveDir:process.cwd()},
    outfile:'work/document-numbering-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',
  });
  const app=await import('../work/document-numbering-test.mjs');
  const db=app.database;
  await db.batch([
    db.prepare('CREATE TABLE categories(id INTEGER PRIMARY KEY,name TEXT,prefix TEXT,counter INTEGER,updated_at TEXT)'),
    db.prepare('CREATE TABLE documents(id INTEGER PRIMARY KEY,generated_code TEXT UNIQUE,type TEXT,category_id INTEGER)'),
    db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY AUTOINCREMENT,draft_invoice_id INTEGER)'),
    db.prepare("INSERT INTO categories VALUES(1,'Media Guide','MG',100,'legacy timestamp')"),
    db.prepare("INSERT INTO documents VALUES(1,'Legacy-Client-MG0095','invoice',1)"),
    db.prepare('INSERT INTO production_work_orders VALUES(7,NULL),(12,NULL)'),
    db.prepare('DELETE FROM production_work_orders WHERE id=12'),
  ]);
  const legacyDocuments=(await db.prepare('SELECT * FROM documents').all()).results;
  const legacyOrders=(await db.prepare('SELECT * FROM production_work_orders').all()).results;
  await app.ensureDocumentMetadata();
  await app.ensureDocumentMetadata();
  await db.prepare('INSERT INTO reusable_document_serials VALUES(1,4),(1,12)').run();

  // Previously reserved invoice numbers remain untouched: the WO allocator uses
  // the WO high-water mark (including deleted IDs), not the invoice counter.
  assert.equal(await app.reserveWorkOrderNumber(),13);
  assert.equal((await db.prepare('SELECT counter FROM categories WHERE id=1').first()).counter,100);
  assert.deepEqual((await db.prepare('SELECT serial FROM reusable_document_serials ORDER BY serial').all()).results.map(row=>row.serial),[4,12]);
  assert.equal(await app.reserveWorkOrderNumber(),14);
  assert.deepEqual(await app.reserveDocumentNumber(1),{prefix:'MG',counter:4});
  assert.equal((await db.prepare('SELECT counter FROM categories WHERE id=1').first()).counter,100);

  // A live WO-0007 does not reserve invoice MG0007. Conversely, a live invoice
  // MG0007 does not block reuse of a deleted WO-0007.
  await app.releaseDocumentSerial(1,7).run();
  assert.deepEqual(await app.reserveDocumentNumber(1),{prefix:'MG',counter:7});
  await db.prepare("INSERT INTO documents(id,generated_code,type,category_id) VALUES(2,'New-Client-MG0007','invoice',1)").run();
  await app.releaseDocumentSerial(1,7).run();
  assert.equal(await db.prepare('SELECT serial FROM reusable_document_serials WHERE serial=7').first(),null,'A live invoice still protects its own serial');
  await app.releaseWorkOrderNumber(7).run();
  assert.equal(await db.prepare('SELECT serial FROM reusable_work_order_serials WHERE serial=7').first(),null,'A live work order still protects its own serial');
  await db.batch([db.prepare('DELETE FROM production_work_orders WHERE id=7'),app.releaseWorkOrderNumber(7)]);
  assert.equal(await app.reserveWorkOrderNumber(),7);
  await db.prepare('INSERT INTO production_work_orders VALUES(7,NULL)').run();

  const numbers=await Promise.all(Array.from({length:8},()=>app.reserveWorkOrderNumber()));
  assert.equal(new Set(numbers).size,8,'Concurrent work-order allocations are unique');
  assert.deepEqual(numbers.slice().sort((a,b)=>a-b),[15,16,17,18,19,20,21,22]);
  assert.equal((await db.prepare('SELECT counter FROM categories WHERE id=1').first()).counter,100);
  assert.deepEqual(await app.reserveDocumentNumber(1),{prefix:'MG',counter:12});
  assert.deepEqual(await app.reserveDocumentNumber(1),{prefix:'MG',counter:101},'After deleted invoice slots, the legacy invoice high-water mark continues forward');
  assert.deepEqual(await app.reserveDocumentNumber(1,'quotation'),{prefix:'QMG',counter:1});
  assert.equal((await db.prepare('SELECT counter FROM categories WHERE id=1').first()).counter,101);

  await app.ensureDocumentMetadata();
  const documents=(await db.prepare('SELECT id,generated_code,type,category_id FROM documents WHERE id=1').all()).results;
  assert.deepEqual(documents,legacyDocuments,'No migration may renumber existing invoices');
  assert.deepEqual((await db.prepare('SELECT * FROM production_work_orders WHERE id=7').all()).results,legacyOrders,'No migration may renumber existing work orders');
});
