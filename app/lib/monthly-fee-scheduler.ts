import { database } from './database';
import { runMonthlyFeeInvoices } from './monthly-fee-invoices';
import { flushMonthlyFeeNotices } from './monthly-fee-notices';

export function billingClock(now: Date) {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const part=(name:string)=>parts.find(item=>item.type===name)!.value;
  return {date:`${part('year')}-${part('month')}-${part('day')}`,hour:Number(part('hour')),minute:Number(part('minute'))};
}

let ready:Promise<unknown>|null=null;
async function ensureDailyRuns() {
  ready ??= database.prepare(`CREATE TABLE IF NOT EXISTS monthly_fee_daily_runs (
    date TEXT PRIMARY KEY, token TEXT NOT NULL, locked_until INTEGER NOT NULL,
    completed_at TEXT, created INTEGER NOT NULL DEFAULT 0, existing INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)` ).run();
  try {await ready;} catch(error) {ready=null;throw error;}
}

/** The existing authenticated minute pulse is the primary clock. Cairo's IANA
 * timezone keeps 13:00 correct through summer/winter changes. Vercel's daily
 * invocation is a fallback; neither caller can generate invoices before 13:00. */
export async function runScheduledMonthlyFees(now=new Date()) {
  const {date,hour}=billingClock(now);
  const empty={date,created:0,existing:0,errors:0};
  if(hour<13) return {...empty,skipped:'before-schedule' as const};
  await ensureDailyRuns();
  const token=crypto.randomUUID(),timestamp=now.getTime();
  const lease=await database.batch([
    database.prepare(`INSERT INTO monthly_fee_daily_runs(date,token,locked_until) VALUES(?,?,?)
      ON CONFLICT(date) DO UPDATE SET token=excluded.token,locked_until=excluded.locked_until,updated_at=CURRENT_TIMESTAMP
      WHERE completed_at IS NULL AND locked_until<=?`).bind(date,token,timestamp+180_000,timestamp),
    database.prepare('SELECT token,completed_at FROM monthly_fee_daily_runs WHERE date=?').bind(date),
  ]);
  const row=lease[1].rows[0];
  if(row.token!==token) return {...empty,skipped:row.completed_at?'completed' as const:'running' as const};
  try {
    const invoices=await runMonthlyFeeInvoices(date);
    const notices=await flushMonthlyFeeNotices(timestamp);
    const errors=invoices.errors+notices.errors;
    const complete=errors===0 && notices.pending===0;
    await database.prepare(`UPDATE monthly_fee_daily_runs SET locked_until=?,completed_at=?,created=created+?,existing=existing+?,errors=?,updated_at=CURRENT_TIMESTAMP WHERE date=? AND token=?`)
      .bind(complete?0:timestamp+60_000,complete?now.toISOString():null,invoices.created,invoices.existing,errors,date,token).run();
    return {...invoices,errors,notices};
  } catch(error) {
    await database.prepare('UPDATE monthly_fee_daily_runs SET locked_until=?,errors=errors+1,updated_at=CURRENT_TIMESTAMP WHERE date=? AND token=?')
      .bind(timestamp+60_000,date,token).run();
    throw error;
  }
}
