import { database } from './database';

let ready:Promise<void>|null=null;
/** WO display numbers are reusable; financial references use this immutable identity. */
export async function ensureCrewLedgerOrderIdentity() {
  ready??=(async()=>{
    const columns=(await database.prepare('PRAGMA table_info(production_work_orders)').all<{name:string}>()).results;
    if(!columns.length) throw new Error('Production database has not been initialized.');
    if(!columns.some(column=>column.name==='ledger_uid')) {
      try { await database.prepare("ALTER TABLE production_work_orders ADD COLUMN ledger_uid TEXT NOT NULL DEFAULT ''").run(); }
      catch(error) { if(!/duplicate column name/i.test(String(error))) throw error; }
    }
    await database.batch([
      database.prepare("UPDATE production_work_orders SET ledger_uid=lower(hex(randomblob(16))) WHERE ledger_uid=''"),
      database.prepare("CREATE UNIQUE INDEX IF NOT EXISTS production_order_ledger_uid ON production_work_orders(ledger_uid) WHERE ledger_uid<>''"),
      database.prepare(`CREATE TRIGGER IF NOT EXISTS production_order_ledger_identity AFTER INSERT ON production_work_orders
        WHEN NEW.ledger_uid='' BEGIN
          UPDATE production_work_orders SET ledger_uid=lower(hex(randomblob(16))) WHERE id=NEW.id;
        END`),
    ]);
  })();
  try {await ready;} catch(error) {ready=null;throw error;}
}
