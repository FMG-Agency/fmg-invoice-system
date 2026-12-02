import { database } from './database';
import { cairoLocalEpoch, ensureTasksDatabase } from './tasks';
import { ensureNotificationsDatabase, sendNotificationPush } from './notifications';

export const reminderOffsets = [-60,-30,-15,-5,0,15,30,60] as const;
export function dueReminder(deadline:string,now:number){
 const epoch=cairoLocalEpoch(deadline),elapsed=(now-epoch)/60000;
 if(!Number.isFinite(elapsed)||elapsed < -60 || elapsed >=65)return null;
 const stage=[...reminderOffsets].reverse().find(n=>elapsed>=n)!;
 return {stage,minutes:Math.ceil(Math.abs(elapsed)),overdue:elapsed>=0};
}

export async function runTaskReminders(now=Date.now()){
 await ensureTasksDatabase();await ensureNotificationsDatabase();
 await database.prepare(`CREATE TABLE IF NOT EXISTS task_reminder_receipts (
 task_id INTEGER NOT NULL REFERENCES agency_tasks(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL,deadline TEXT NOT NULL,revision TEXT NOT NULL,stage INTEGER NOT NULL,
 claim TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(task_id,user_id,deadline,revision,stage))`).run();
 // Local date bounds limit work while retaining Cairo daylight-saving conversion below.
 const dateFrom=new Date(now-86400000).toISOString().slice(0,10);
 const dateTo=new Date(now+86400000).toISOString().slice(0,10);
 const rows=await database.prepare(`SELECT id,title,deadline_at,revision_token,plan_slot,assigned_user_id,assigned_users_json
 FROM agency_tasks WHERE status='assigned' AND deadline_at>=? AND deadline_at<?`).bind(dateFrom,dateTo).all<{id:number;title:string;deadline_at:string;revision_token:string;plan_slot:string;assigned_user_id:number;assigned_users_json:string}>();
 let sent=0;
 for(const task of rows.results){
  const due=dueReminder(task.deadline_at,now);if(!due)continue;
  const people=JSON.parse(task.assigned_users_json||'[]') as {id:number}[];
  const recipients=[...new Set(people.length?people.map(p=>p.id):[task.assigned_user_id])];
  for(const userId of recipients){
   const claim=crypto.randomUUID();
   const input={type:'task_deadline_reminder',title:due.overdue?'Task overdue':'Task deadline reminder',message:`${task.title} · ${due.overdue?(due.minutes===0?'Deadline reached':`${due.minutes} minutes overdue`):`${due.minutes} minutes remaining`}. Please submit your part.`,targetView:task.plan_slot?'standard-tasks' as const:'tasks' as const,entityId:task.id};
   const result=await database.batch([
    database.prepare(`INSERT OR IGNORE INTO task_reminder_receipts(task_id,user_id,deadline,revision,stage,claim)
     SELECT id,?,deadline_at,revision_token,?,? FROM agency_tasks t WHERE id=? AND status='assigned' AND deadline_at=? AND revision_token=?
     AND EXISTS(SELECT 1 FROM auth_users u WHERE u.id=? AND u.active=1)
     AND (CASE WHEN json_array_length(assigned_users_json)>0 THEN EXISTS(SELECT 1 FROM json_each(assigned_users_json) a WHERE json_extract(a.value,'$.id')=?) ELSE assigned_user_id=? END)
     AND NOT EXISTS(SELECT 1 FROM task_submissions s WHERE s.task_id=t.id AND s.user_id=?)`).bind(userId,due.stage,claim,task.id,task.deadline_at,task.revision_token,userId,userId,userId,userId),
    database.prepare(`INSERT INTO system_notifications(user_id,type,title,message,target_view,entity_id)
     SELECT user_id,?,?,?,?,task_id FROM task_reminder_receipts WHERE claim=?`).bind(input.type,input.title,input.message.slice(0,600),input.targetView,claim)
   ]);
   if(result[1].rowsAffected){
    sent++;
    try{await sendNotificationPush(userId,Number(result[1].lastInsertRowid),input);}catch{console.error('Task reminder push failed');}
   }
  }
 }
 return {sent};
}
