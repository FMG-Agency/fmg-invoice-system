import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';
test('eight deadline stages are Cairo-aware, deduplicated and scoped to undelivered assignees',async()=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 await build({stdin:{contents:"export * from './app/lib/task-reminders';export {database} from './app/lib/database';export {ensureTasksDatabase,cairoLocalEpoch} from './app/lib/tasks';export {GET} from './app/api/cron/task-reminders/route';",resolveDir:process.cwd()},outfile:'work/task-reminders-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'no-push',setup(b){b.onResolve({filter:/notifications$/},()=>({path:'notifications',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`export async function ensureNotificationsDatabase(){};export async function sendNotificationPush(user,id,input){globalThis.reminderPushes.push({user,id,input})}`}));}}]});
 const app=await import('../work/task-reminders-test.mjs');const db=app.database;
 await db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER)').run();await db.prepare('INSERT INTO auth_users VALUES(1,1),(2,1),(3,0)').run();
 await db.prepare("CREATE TABLE system_notifications(id INTEGER PRIMARY KEY,user_id INTEGER,type TEXT,title TEXT,message TEXT,target_view TEXT,entity_id INTEGER)").run();
 await app.ensureTasksDatabase();globalThis.reminderPushes=[];
 const deadline='2026-12-02T20:00';const epoch=app.cairoLocalEpoch(deadline);
 assert.equal(epoch,Date.parse('2026-12-02T18:00:00Z'));
 assert.equal(app.dueReminder(deadline,epoch-61*60000),null);assert.equal(app.dueReminder(deadline,epoch+65*60000),null);assert.equal(app.dueReminder('bad',epoch),null);
 await db.prepare(`INSERT INTO agency_tasks(id,title,start_at,deadline_at,assigned_user_id,assigned_user_name,created_by_user_id,created_by_name,assigned_users_json,individual_tracking,plan_slot) VALUES(1,'Fixture','2026-12-02T11:00',?,1,'A',1,'Sender','[{"id":1},{"id":2},{"id":3}]','1','1/2026/12/1')`).bind(deadline).run();
 await db.prepare("INSERT INTO task_submissions(task_id,user_id,user_name,method,submitted_at) VALUES(1,2,'B','flash_drive','2026-12-02T18:00')").run();
 for(const offset of app.reminderOffsets){const results=await Promise.all([app.runTaskReminders(epoch+offset*60000),app.runTaskReminders(epoch+offset*60000)]);assert.equal(results.reduce((n,r)=>n+r.sent,0),1);}
 assert.equal(globalThis.reminderPushes.length,8);assert.ok(globalThis.reminderPushes.every(p=>p.user===1&&p.input.targetView==='standard-tasks'));
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM system_notifications').first()).n,8);
 await db.prepare("UPDATE agency_tasks SET status='submitted'").run();assert.equal((await app.runTaskReminders(epoch)).sent,0);
 await db.prepare("UPDATE agency_tasks SET status='assigned',deadline_at='2026-12-03T20:00'").run();assert.equal((await app.runTaskReminders(epoch)).sent,0);
 assert.equal((await app.runTaskReminders(app.cairoLocalEpoch('2026-12-03T20:00'))).sent,1);
 await db.prepare("UPDATE agency_tasks SET revision_token='new-revision'").run();assert.equal((await app.runTaskReminders(app.cairoLocalEpoch('2026-12-03T20:00'))).sent,1);
 const prior=process.env.TASK_REMINDER_SECRET;delete process.env.TASK_REMINDER_SECRET;assert.equal((await app.GET(new Request('https://test/api/cron/task-reminders'))).status,401);process.env.TASK_REMINDER_SECRET='fixture-only';assert.equal((await app.GET(new Request('https://test/api/cron/task-reminders',{headers:{authorization:'Bearer wrong'}}))).status,401);if(prior)process.env.TASK_REMINDER_SECRET=prior;else delete process.env.TASK_REMINDER_SECRET;
 await db.prepare('DELETE FROM agency_tasks').run();assert.equal((await app.runTaskReminders(epoch)).sent,0);
});
