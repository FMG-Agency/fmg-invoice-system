import {database} from './database';
import {ensureNotificationsDatabase, sendNotificationPush} from './notifications';

const LEASE_MS=90_000, MAX_ATTEMPTS=4, EXPIRE_MS=86_400_000;
const RETRY_MS=[60_000,300_000,900_000];
const noticeType='document_invoice_created';
type Row=Record<string,unknown>;
let ready:Promise<void>|null=null;
export async function ensureMonthlyFeeNotices(){
  ready??=(async()=>{
    await ensureNotificationsDatabase();
    // Clearing the bell or deleting a document must not erase its receipt.
    await database.batch([
      database.prepare(`CREATE TABLE IF NOT EXISTS monthly_fee_notice_receipts (
        client_id INTEGER NOT NULL,service_month TEXT NOT NULL,user_id INTEGER NOT NULL,
        document_id INTEGER NOT NULL,document_created_at TEXT NOT NULL,document_code TEXT NOT NULL,
        notification_id INTEGER,title TEXT NOT NULL,message TEXT NOT NULL,
        receipt_token TEXT NOT NULL UNIQUE,push_state TEXT NOT NULL DEFAULT 'pending'
          CHECK(push_state IN ('pending','accepted','skipped','exhausted')),
        attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT NOT NULL DEFAULT '',lease_until INTEGER NOT NULL DEFAULT 0,
        created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
        PRIMARY KEY(client_id,service_month,user_id))`),
      database.prepare('CREATE INDEX IF NOT EXISTS monthly_fee_notice_due ON monthly_fee_notice_receipts(push_state,next_attempt_at,lease_until)'),
    ]);
  })();
  try{await ready;}catch(error){ready=null;throw error;}
}

const unrecordedSql=`SELECT x.client_id,x.service_month,x.due_date,x.document_id,x.document_created_at,x.document_code,
  u.id AS user_id,COALESCE(NULLIF(c.company_name,''),c.name) AS client_name,d.total,d.currency
  FROM monthly_fee_invoice_cycles x
  JOIN documents d ON d.id=x.document_id AND d.created_at=x.document_created_at
    AND d.generated_code=x.document_code AND d.client_id=x.client_id AND d.type='invoice'
  JOIN clients c ON c.id=x.client_id
  JOIN auth_users u ON u.active=1 AND u.is_admin=1 AND u.client_id IS NULL
  WHERE x.outcome='created' AND NOT EXISTS(SELECT 1 FROM monthly_fee_notice_receipts r
    WHERE r.client_id=x.client_id AND r.service_month=x.service_month AND r.user_id=u.id)`;

function noticeText(row:Row){
  const [year,month]=String(row.service_month).split('-').map(Number);
  const period=new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(year,month-1,1)));
  const amount=`${String(row.currency)} ${new Intl.NumberFormat('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(row.total))}`;
  return {title:`Monthly invoice ready · ${String(row.document_code)}`.slice(0,180),
    message:`${String(row.client_name)} · Monthly Fees — ${period} · ${amount}. Due ${String(row.due_date)}. Invoice ${String(row.document_code)} is ready for Send To.`.slice(0,600)};
}

/** Bell receipts survive clearing and worker interruption. Push is best effort. */
export async function flushMonthlyFeeNotices(now=Date.now()){
  if(!Number.isFinite(now))throw new Error('Invalid notification time.');
  await ensureMonthlyFeeNotices();
  const result={created:0,pushed:0,pending:0,errors:0,pushErrors:0,exhausted:0,skipped:0};
  const candidates=(await database.prepare(`${unrecordedSql} ORDER BY x.due_date,x.client_id,u.id LIMIT 40`).all()).results;
  for(const row of candidates){
    const token=crypto.randomUUID();
    const {title,message}=noticeText(row);
    try{
      const inserted=await database.batch([
        database.prepare(`INSERT OR IGNORE INTO monthly_fee_notice_receipts
          (client_id,service_month,user_id,document_id,document_created_at,document_code,title,message,receipt_token,created_ms,updated_ms)
          SELECT client_id,service_month,user_id,document_id,document_created_at,document_code,?,?,?,?,?
          FROM (${unrecordedSql}) WHERE client_id=? AND service_month=? AND user_id=?
            AND document_id=? AND document_created_at=? AND document_code=?`)
          .bind(title,message,token,now,now,row.client_id,row.service_month,row.user_id,row.document_id,row.document_created_at,row.document_code),
        database.prepare(`INSERT INTO system_notifications(user_id,type,title,message,target_view,entity_id)
          SELECT user_id,?,title,message,'invoice',document_id FROM monthly_fee_notice_receipts WHERE receipt_token=?`).bind(noticeType,token),
        database.prepare('UPDATE monthly_fee_notice_receipts SET notification_id=last_insert_rowid() WHERE receipt_token=?').bind(token),
      ]);
      result.created+=inserted[1].rowsAffected;
    }catch{
      result.errors++;
      console.error('Monthly invoice bell notification could not be recorded');
    }
  }
  return finishPushes(now,result);
}

async function finishPushes(now:number,result:{created:number;pushed:number;pending:number;errors:number;pushErrors:number;exhausted:number;skipped:number}){
  const skipped=await database.prepare(`UPDATE monthly_fee_notice_receipts SET push_state='skipped',lease_token='',lease_until=0,updated_ms=?
    WHERE push_state='pending' AND lease_until<=? AND (
      NOT EXISTS(SELECT 1 FROM system_notifications n WHERE n.id=notification_id AND n.user_id=monthly_fee_notice_receipts.user_id)
      OR NOT EXISTS(SELECT 1 FROM auth_users u WHERE u.id=monthly_fee_notice_receipts.user_id AND u.active=1 AND u.is_admin=1 AND u.client_id IS NULL)
      OR NOT EXISTS(SELECT 1 FROM documents d WHERE d.id=document_id AND d.created_at=document_created_at AND d.generated_code=document_code))`).bind(now,now).run();
  result.skipped+=skipped.meta.changes;
  const expired=await database.prepare(`UPDATE monthly_fee_notice_receipts SET push_state='exhausted',lease_token='',lease_until=0,updated_ms=?
    WHERE push_state='pending' AND lease_until<=? AND (attempts>=? OR created_ms<=?)`).bind(now,now,MAX_ATTEMPTS,now-EXPIRE_MS).run();
  result.exhausted+=expired.meta.changes;
  const pending=(await database.prepare(`SELECT * FROM monthly_fee_notice_receipts WHERE push_state='pending'
    AND next_attempt_at<=? AND lease_until<=? AND attempts<? ORDER BY created_ms,user_id,document_id LIMIT 8`).bind(now,now,MAX_ATTEMPTS).all()).results;
  return runPendingPushes(now,result,pending);
}

async function runPendingPushes(now:number,result:{created:number;pushed:number;pending:number;errors:number;pushErrors:number;exhausted:number;skipped:number},pending:Row[]){
  async function deliver(row:Row){
    const token=crypto.randomUUID();
    const claim=await database.prepare(`UPDATE monthly_fee_notice_receipts SET lease_token=?,lease_until=?,attempts=attempts+1,updated_ms=?
      WHERE client_id=? AND service_month=? AND user_id=? AND push_state='pending' AND next_attempt_at<=? AND lease_until<=? AND attempts<?
      AND EXISTS(SELECT 1 FROM system_notifications n WHERE n.id=notification_id AND n.user_id=monthly_fee_notice_receipts.user_id)
      AND EXISTS(SELECT 1 FROM auth_users u WHERE u.id=monthly_fee_notice_receipts.user_id AND u.active=1 AND u.is_admin=1 AND u.client_id IS NULL)
      AND EXISTS(SELECT 1 FROM documents d WHERE d.id=document_id AND d.created_at=document_created_at AND d.generated_code=document_code)
      RETURNING attempts`).bind(token,now+LEASE_MS,now,row.client_id,row.service_month,row.user_id,now,now,MAX_ATTEMPTS).first<{attempts:number}>();
    if(!claim)return;
    let state:'pending'|'accepted'|'skipped'|'exhausted'='pending';
    try{
      const delivery=await sendNotificationPush(Number(row.user_id),Number(row.notification_id),{
        type:noticeType,title:String(row.title),message:String(row.message),targetView:'invoice',entityId:Number(row.document_id),
      });
      if(delivery.accepted>0){
        // Aggregate outcomes cannot safely retry only failed devices after
        // partial success. Do not alert successful devices repeatedly.
        state='accepted';result.pushed++;
      }else if(!delivery.configured || delivery.statuses.length===0 || delivery.statuses.every(status=>status===404 || status===410)){
        state='skipped';result.skipped++;
      }else result.pushErrors++;
    }catch{
      result.pushErrors++;
      console.error('Monthly invoice push attempt failed');
    }
    if(state==='pending' && claim.attempts>=MAX_ATTEMPTS){state='exhausted';result.exhausted++;}
    const next=state==='pending'?now+RETRY_MS[Math.min(claim.attempts-1,RETRY_MS.length-1)]:0;
    await database.prepare(`UPDATE monthly_fee_notice_receipts SET push_state=?,next_attempt_at=?,lease_token='',lease_until=0,updated_ms=?
      WHERE client_id=? AND service_month=? AND user_id=? AND lease_token=?`).bind(state,next,now,row.client_id,row.service_month,row.user_id,token).run();
  }
  for(let index=0;index<pending.length;index+=4){
    const deliveries=await Promise.allSettled(pending.slice(index,index+4).map(deliver));
    result.errors+=deliveries.filter(delivery=>delivery.status==='rejected').length;
  }
  const counts=await database.prepare(`SELECT (SELECT COUNT(*) FROM monthly_fee_notice_receipts WHERE push_state='pending')
    +(SELECT COUNT(*) FROM (${unrecordedSql})) AS pending`).first<{pending:number}>();
  result.pending=Number(counts?.pending || 0);
  return result;
}
