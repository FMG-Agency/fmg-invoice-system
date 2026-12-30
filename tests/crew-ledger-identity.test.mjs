import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

test('talent source identities survive edits/restores and cannot follow a reused work-order serial',async()=>{
  const previous={url:process.env.TURSO_DATABASE_URL,token:process.env.TURSO_AUTH_TOKEN};
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:"export * from './app/lib/crew-ledger-identity';export {database,closeFixture} from './app/lib/database';",resolveDir:process.cwd()},outfile:'work/crew-ledger-identity-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-db',setup(b){b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeFixture(){client?.close();client=null;}',loader:'ts'}));}}]});
  const app=await import('../work/crew-ledger-identity-test.mjs');const db=app.database;
  try {
    await db.prepare('CREATE TABLE production_work_orders(id INTEGER PRIMARY KEY,client_name TEXT,work_date TEXT,production_options_json TEXT,created_at TEXT)').run();
    await db.prepare("INSERT INTO production_work_orders VALUES(9,'Brand','2026-12-30','[]','2026-12-30 12:00:00')").run();
    const before=await db.prepare('SELECT * FROM production_work_orders').first();
    await Promise.all([app.ensureCrewLedgerOrderIdentity(),app.ensureCrewLedgerOrderIdentity()]);
    const original=await db.prepare('SELECT * FROM production_work_orders').first();
    const {ledger_uid,...legacy}=original;
    assert.deepEqual(legacy,before);assert.match(ledger_uid,/^[a-f0-9]{32}$/);
    await db.prepare("UPDATE production_work_orders SET work_date='2026-12-31' WHERE id=9").run();
    assert.equal((await db.prepare('SELECT ledger_uid FROM production_work_orders').first()).ledger_uid,ledger_uid);
    await db.prepare('DELETE FROM production_work_orders WHERE id=9').run();
    await db.prepare("INSERT INTO production_work_orders(id,client_name,work_date,production_options_json,created_at) VALUES(9,'Different shoot','2026-12-30','[]','2026-12-30 12:00:00')").run();
    const replacement=await db.prepare('SELECT * FROM production_work_orders').first();
    assert.notEqual(replacement.ledger_uid,ledger_uid,'Even the same numeric ID and creation timestamp cannot inherit the old account link');
    await db.prepare('DELETE FROM production_work_orders WHERE id=9').run();
    await db.prepare('INSERT INTO production_work_orders(id,client_name,work_date,production_options_json,created_at,ledger_uid) VALUES(?,?,?,?,?,?)').bind(original.id,original.client_name,original.work_date,original.production_options_json,original.created_at,ledger_uid).run();
    assert.equal((await db.prepare('SELECT ledger_uid FROM production_work_orders').first()).ledger_uid,ledger_uid,'Restoring the actual archived row keeps its original identity');
    await assert.rejects(db.prepare("INSERT INTO production_work_orders(id,ledger_uid) VALUES(10,?)").bind(ledger_uid).run(),/UNIQUE/);
  } finally {
    app.closeFixture();
    if(previous.url===undefined)delete process.env.TURSO_DATABASE_URL;else process.env.TURSO_DATABASE_URL=previous.url;
    if(previous.token===undefined)delete process.env.TURSO_AUTH_TOKEN;else process.env.TURSO_AUTH_TOKEN=previous.token;
  }
});
