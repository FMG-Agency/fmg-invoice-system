import { database } from './database';
import { ensureClientLedger } from './client-ledger';
import { ensureClientEngagementDatabase } from './client-engagement-store';
import { clientTrialDates } from './client-engagement';
import { ensureNotificationsDatabase, sendNotificationPush } from './notifications';
import type { NotificationTargetView } from '../types';

const TYPE = 'client_trial_ended';
const LEASE_MS = 90_000, MAX_ATTEMPTS = 4, EXPIRE_MS = 86_400_000;
const RETRY_MS = [60_000, 300_000, 900_000];
type Row = Record<string, unknown>;
type Result = { created: number; pushed: number; pending: number; errors: number; pushErrors: number; exhausted: number; skipped: number };

const candidateSql = `SELECT c.id AS client_id,c.created_at AS client_created_at,c.trial_revision,c.trial_enabled_at,
  COALESCE(NULLIF(c.company_name,''),c.name) AS client_name,COALESCE(p.start_date,c.start_date,'') AS start_date,c.post_trial_monthly_fee,
  json_array(c.created_at,c.client_type,c.trial_enabled,c.trial_revision,c.trial_enabled_at,
    COALESCE(p.start_date,c.start_date,''),c.post_trial_monthly_fee,COALESCE(p.status,c.lifecycle_status,'')) AS fingerprint
  FROM clients c LEFT JOIN client_ledger_profiles p ON p.client_id=c.id
  WHERE c.client_type='retainer' AND c.trial_enabled=1 AND c.trial_enabled_at<>''
    AND COALESCE(p.status,c.lifecycle_status,'')='active' AND c.post_trial_monthly_fee IS NOT NULL`;
const allowedUser = `(u.active=1 AND ((u.is_admin=1 AND u.client_id IS NULL)
  OR (u.client_id=c.client_id AND u.role_label IN ('Client Portal','Client Owner','Client Finance'))))`;
const identityMatch = `r.client_id=c.client_id AND r.client_created_at=c.client_created_at
  AND r.trial_enabled_at=c.trial_enabled_at AND r.trial_revision=c.trial_revision AND r.user_id=u.id`;
const liveReceipt = `EXISTS(SELECT 1 FROM (${candidateSql}) c JOIN auth_users u ON u.id=client_trial_notice_receipts.user_id
  WHERE c.client_id=client_trial_notice_receipts.client_id AND c.fingerprint=client_trial_notice_receipts.fingerprint AND ${allowedUser})`;

let ready: Promise<void> | null = null;
export async function ensureClientTrialNotices() {
  ready ??= (async () => {
    await ensureClientLedger();
    await ensureClientEngagementDatabase();
    await ensureNotificationsDatabase();
    // Receipts deliberately survive clearing the bell and deleting/restoring a client.
    await database.batch([
      database.prepare(`CREATE TABLE IF NOT EXISTS client_trial_notice_receipts (
        client_id INTEGER NOT NULL,client_created_at TEXT NOT NULL,trial_enabled_at TEXT NOT NULL,
        trial_revision INTEGER NOT NULL,user_id INTEGER NOT NULL,fingerprint TEXT NOT NULL,
        trial_end_date TEXT NOT NULL,fee_effective_date TEXT NOT NULL,notification_id INTEGER,
        title TEXT NOT NULL,message TEXT NOT NULL,target_view TEXT NOT NULL,receipt_token TEXT NOT NULL UNIQUE,
        push_state TEXT NOT NULL DEFAULT 'pending' CHECK(push_state IN ('pending','accepted','skipped','exhausted')),
        attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT NOT NULL DEFAULT '',lease_until INTEGER NOT NULL DEFAULT 0,
        created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
        PRIMARY KEY(client_id,client_created_at,trial_enabled_at,trial_revision,user_id))`),
      database.prepare('CREATE INDEX IF NOT EXISTS client_trial_notice_due ON client_trial_notice_receipts(push_state,next_attempt_at,lease_until)'),
    ]);
  })();
  try { await ready; } catch (error) { ready = null; throw error; }
}

function cairoDay(now: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function enrolledByNow(value: unknown, now: Date) {
  const raw = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw <= cairoDay(now);
  const normalized = raw.replace(' ', 'T');
  const date = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : normalized + 'Z');
  return Number.isFinite(date.getTime()) && date.getTime() <= now.getTime();
}

function eligible(row: Row, now: Date) {
  const dates = clientTrialDates(String(row.start_date || ''));
  const amount = Number(row.post_trial_monthly_fee);
  return dates && dates.trialEndDate <= cairoDay(now) && enrolledByNow(row.trial_enabled_at, now)
    && Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000_000 ? dates : null;
}

function noticeText(row: Row, dates: { trialEndDate: string; feeEffectiveDate: string }) {
  const amount = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(row.post_trial_monthly_fee));
  return {
    title: `Trial period ended · ${String(row.client_name)}`.slice(0, 180),
    message: `${String(row.client_name)} · The 3-month trial ended on ${dates.trialEndDate}. The monthly fee is EGP ${amount} from ${dates.feeEffectiveDate}.`.slice(0, 600),
  };
}

/** The existing minute pulse and daily fallback both call this worker. Only
 * explicitly confirmed trial settings qualify; legacy defaults never notify. */
export async function runClientTrialNotices(now = new Date()): Promise<Result> {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid trial notification time.');
  await ensureClientTrialNotices();
  const timestamp = now.getTime();
  const result: Result = { created: 0, pushed: 0, pending: 0, errors: 0, pushErrors: 0, exhausted: 0, skipped: 0 };
  const candidates = (await database.prepare(`${candidateSql} ORDER BY c.id`).all()).results;
  let remaining = 40;
  for (const client of candidates) {
    const dates = eligible(client, now);
    if (!dates) continue;
    const users = (await database.prepare(`SELECT u.id,u.client_id FROM (${candidateSql}) c JOIN auth_users u ON ${allowedUser}
      WHERE c.client_id=? AND c.fingerprint=? AND NOT EXISTS(SELECT 1 FROM client_trial_notice_receipts r WHERE ${identityMatch})
      ORDER BY u.id LIMIT ?`).bind(client.client_id, client.fingerprint, remaining).all()).results;
    const { title, message } = noticeText(client, dates);
    for (const user of users) {
      const token = crypto.randomUUID();
      const targetView: NotificationTargetView = user.client_id == null ? 'client-portal-admin' : 'dashboard';
      try {
        const inserted = await database.batch([
          database.prepare(`INSERT OR IGNORE INTO client_trial_notice_receipts
            (client_id,client_created_at,trial_enabled_at,trial_revision,user_id,fingerprint,trial_end_date,fee_effective_date,
              title,message,target_view,receipt_token,created_ms,updated_ms)
            SELECT c.client_id,c.client_created_at,c.trial_enabled_at,c.trial_revision,u.id,c.fingerprint,?,?,?,?,?,?,?,?
            FROM (${candidateSql}) c JOIN auth_users u ON ${allowedUser}
            WHERE c.client_id=? AND c.fingerprint=? AND u.id=?
              AND NOT EXISTS(SELECT 1 FROM client_trial_notice_receipts r WHERE ${identityMatch})`)
            .bind(dates.trialEndDate, dates.feeEffectiveDate, title, message, targetView, token, timestamp, timestamp, client.client_id, client.fingerprint, user.id),
          database.prepare(`INSERT INTO system_notifications(user_id,type,title,message,target_view,entity_id)
            SELECT user_id,?,title,message,target_view,client_id FROM client_trial_notice_receipts WHERE receipt_token=?`).bind(TYPE, token),
          database.prepare('UPDATE client_trial_notice_receipts SET notification_id=last_insert_rowid() WHERE receipt_token=?').bind(token),
        ]);
        result.created += inserted[1].rowsAffected;
      } catch {
        result.errors++;
        console.error('Client trial bell notification could not be recorded');
      }
      remaining--;
    }
    if (remaining <= 0) break;
  }
  await finishPushes(timestamp, result);
  // Include unrecorded eligible recipients so scheduler health reflects a queue
  // larger than one batch or a failed transactional inbox insertion.
  for (const client of candidates) if (eligible(client, now)) {
    const row = await database.prepare(`SELECT COUNT(*) AS count FROM (${candidateSql}) c JOIN auth_users u ON ${allowedUser}
      WHERE c.client_id=? AND c.fingerprint=? AND NOT EXISTS(SELECT 1 FROM client_trial_notice_receipts r WHERE ${identityMatch})`)
      .bind(client.client_id, client.fingerprint).first<{ count: number }>();
    result.pending += Number(row?.count || 0);
  }
  return result;
}

async function finishPushes(now: number, result: Result) {
  const skipped = await database.prepare(`UPDATE client_trial_notice_receipts SET push_state='skipped',lease_token='',lease_until=0,updated_ms=?
    WHERE push_state='pending' AND lease_until<=? AND (
      NOT EXISTS(SELECT 1 FROM system_notifications n WHERE n.id=notification_id AND n.user_id=client_trial_notice_receipts.user_id)
      OR NOT (${liveReceipt}))`).bind(now, now).run();
  result.skipped += skipped.meta.changes;
  const expired = await database.prepare(`UPDATE client_trial_notice_receipts SET push_state='exhausted',lease_token='',lease_until=0,updated_ms=?
    WHERE push_state='pending' AND lease_until<=? AND (attempts>=? OR created_ms<=?)`).bind(now, now, MAX_ATTEMPTS, now - EXPIRE_MS).run();
  result.exhausted += expired.meta.changes;
  const pending = (await database.prepare(`SELECT * FROM client_trial_notice_receipts WHERE push_state='pending'
    AND next_attempt_at<=? AND lease_until<=? AND attempts<? ORDER BY created_ms,user_id,client_id LIMIT 8`).bind(now, now, MAX_ATTEMPTS).all()).results;
  async function deliver(row: Row) {
    const token = crypto.randomUUID();
    const claim = await database.prepare(`UPDATE client_trial_notice_receipts SET lease_token=?,lease_until=?,attempts=attempts+1,updated_ms=?
      WHERE receipt_token=? AND push_state='pending' AND next_attempt_at<=? AND lease_until<=? AND attempts<?
      AND EXISTS(SELECT 1 FROM system_notifications n WHERE n.id=notification_id AND n.user_id=client_trial_notice_receipts.user_id)
      AND ${liveReceipt} RETURNING attempts`).bind(token, now + LEASE_MS, now, row.receipt_token, now, now, MAX_ATTEMPTS).first<{ attempts: number }>();
    if (!claim) return;
    let state: 'pending' | 'accepted' | 'skipped' | 'exhausted' = 'pending';
    try {
      const delivery = await sendNotificationPush(Number(row.user_id), Number(row.notification_id), {
        type: TYPE, title: String(row.title), message: String(row.message), targetView: String(row.target_view) as NotificationTargetView, entityId: Number(row.client_id),
      });
      if (delivery.accepted > 0) { state = 'accepted'; result.pushed++; }
      else if (!delivery.configured || delivery.statuses.length === 0 || delivery.statuses.every(status => status === 404 || status === 410)) { state = 'skipped'; result.skipped++; }
      else result.pushErrors++;
    } catch { result.pushErrors++; console.error('Client trial push attempt failed'); }
    if (state === 'pending' && claim.attempts >= MAX_ATTEMPTS) { state = 'exhausted'; result.exhausted++; }
    const next = state === 'pending' ? now + RETRY_MS[Math.min(claim.attempts - 1, RETRY_MS.length - 1)] : 0;
    await database.prepare(`UPDATE client_trial_notice_receipts SET push_state=?,next_attempt_at=?,lease_token='',lease_until=0,updated_ms=?
      WHERE receipt_token=? AND lease_token=?`).bind(state, next, now, row.receipt_token, token).run();
  }
  for (let index = 0; index < pending.length; index += 4) {
    const deliveries = await Promise.allSettled(pending.slice(index, index + 4).map(deliver));
    result.errors += deliveries.filter(delivery => delivery.status === 'rejected').length;
  }
  result.pending = Number((await database.prepare("SELECT COUNT(*) AS count FROM client_trial_notice_receipts WHERE push_state='pending'").first<{ count: number }>())?.count || 0);
}
