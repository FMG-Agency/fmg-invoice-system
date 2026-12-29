import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';import {fileURLToPath} from 'node:url';
test('task creator and admin can edit without altering delivery history; others cannot',async()=>{
process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
const path=new URL('../work/task-edit-test.mjs',import.meta.url);
await build({stdin:{contents:"export * from './app/api/tasks/route';export {database} from './app/lib/database';export {ensureTasksDatabase,getTasksState} from './app/lib/tasks';",resolveDir:process.cwd()},outfile:fileURLToPath(path),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'mock-auth',setup(b){b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'test'}));b.onResolve({filter:/lib\/notifications$/},()=>({path:'notify',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},({path})=>({contents:path==='auth'?"export async function ensureAuthDatabase(){};export async function getSession(){return globalThis.taskSession};export async function requirePermission(){return globalThis.taskSession?null:Response.json({}, {status:401})}":"export async function notifyUsers(ids,data){globalThis.taskNotices.push({ids,data})};export async function administratorUserIds(){return [3]};export async function workflowRecipientUserIds(){return []}"}));}}]});
const app=await import(path.href),db=app.database;
await db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,display_name TEXT,username TEXT,role_label TEXT,employee_id INTEGER,client_id INTEGER,active INTEGER,is_admin INTEGER)').run();await db.prepare("INSERT INTO auth_users VALUES(1,'Creator','creator','Account Manager',NULL,NULL,1,0),(2,'Worker','worker','Designer',NULL,NULL,1,0),(3,'Admin','admin','Administrator',NULL,NULL,1,1),(4,'Other','other','Operation Manager',NULL,NULL,1,0)").run();await db.prepare('CREATE TABLE employees(id INTEGER PRIMARY KEY,title TEXT)').run();await app.ensureTasksDatabase();
await db.prepare("INSERT INTO agency_tasks(id,title,details,start_at,deadline_at,assigned_user_id,assigned_user_name,created_by_user_id,created_by_name) VALUES(1,'Original','Original details','2026-10-20T11:00','2026-10-20T20:00',2,'Worker',1,'Creator')").run();await db.prepare("INSERT INTO task_submissions VALUES(1,2,'Worker','Design','flash_drive','','Delivered','2026-10-20T19:00',0)").run();
const data={title:'Updated',details:'Updated brief',notes:'A note',startAt:'2026-10-20T11:00',deadlineAt:'2026-10-21T20:00',assignedUserId:2,gridCells:['video'],gridPostNotes:['Caption']};globalThis.taskNotices=[];
const call=(body)=>app.POST(new Request('https://fixture/api/tasks',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}));
assert.equal((await call({action:'update',id:1,data})).status,401);
for(const id of [2,4]){globalThis.taskSession={userId:id,isAdmin:false,roleLabel:id===4?'Operation Manager':'Designer',displayName:'Other',username:'other'};assert.equal((await call({action:'update',id:1,data})).status,403)}
for(const id of [1,3]){globalThis.taskSession={userId:id,isAdmin:id===3,roleLabel:id===3?'Administrator':'Team Member',displayName:'Editor',username:'editor'};const r=await call({action:'update',id:1,data});assert.equal(r.status,200);assert.equal((await r.json()).tasks[0].title,'Updated')}
const r=await call({action:'update',id:1,data:{...data,assignedUserId:4,additionalUserIds:[2]}});
assert.equal(r.status,200);assert.equal((await r.json()).tasks[0].status,'assigned');
assert.deepEqual(globalThis.taskNotices.at(-1).ids,[4,2,1]);
assert.equal((await call({action:'update',id:1,data:{...data,assignedUserId:999}})).status,400);
assert.equal(globalThis.taskNotices.length,3);assert.deepEqual(globalThis.taskNotices[0].ids,[2]);assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM task_submissions').first()).n,1);assert.equal((await db.prepare('SELECT created_by_user_id AS creator FROM agency_tasks').first()).creator,1);
assert.equal((await call({action:'update',id:1,data:{...data,deadlineAt:data.startAt}})).status,400);
globalThis.taskSession={userId:1,isAdmin:false,roleLabel:'Team Member'};assert.equal((await call({action:'delete',id:1})).status,403);

await db.prepare("UPDATE agency_tasks SET review_required='1',status='submitted' WHERE id=1").run();
globalThis.taskSession={userId:2,isAdmin:false,roleLabel:'Designer',displayName:'Worker'};
assert.equal((await call({action:'approve',id:1,role:'admin'})).status,403);
globalThis.taskSession={userId:3,isAdmin:true,roleLabel:'Administrator',displayName:'Admin'};
assert.equal((await call({action:'approve',id:1,role:'admin'})).status,409);
assert.equal((await call({action:'reject',id:1,userId:2,note:'Too soon'})).status,409);
globalThis.taskSession={userId:1,isAdmin:false,roleLabel:'Account Manager',displayName:'Creator'};
let approval=await call({action:'approve',id:1,role:'creator'});
assert.equal(approval.status,200);
assert.equal((await approval.json()).tasks[0].status,'review');
assert.ok(globalThis.taskNotices.at(-1).ids.includes(3));
assert.equal((await call({action:'approve',id:1,role:'creator'})).status,409);
globalThis.taskSession={userId:3,isAdmin:true,roleLabel:'Administrator',displayName:'Admin'};
approval=await call({action:'approve',id:1,role:'admin'});
assert.equal(approval.status,200);
assert.equal((await approval.json()).tasks[0].status,'submitted');

assert.equal((await call({action:'reject',id:1,userId:2,note:''})).status,400);
globalThis.taskSession={userId:4,isAdmin:false,roleLabel:'Designer',displayName:'Other'};
assert.equal((await call({action:'reject',id:1,userId:2,note:'Change the design'})).status,403);
globalThis.taskSession={userId:3,isAdmin:true,roleLabel:'Administrator',displayName:'Admin'};
const rejected=await call({action:'reject',id:1,userId:2,note:'Change the design'});
assert.equal(rejected.status,200);
assert.deepEqual(globalThis.taskNotices.at(-1).ids,[2]);
assert.equal(globalThis.taskNotices.at(-1).data.type,'task_revision_requested');
assert.ok(globalThis.taskNotices.at(-1).data.message.includes('Change the design'));
assert.equal(globalThis.taskNotices.at(-1).data.targetView,'tasks');
const revised=(await rejected.json()).tasks[0];
assert.equal(revised.status,'assigned');
assert.equal(revised.creatorApproval,'');
assert.equal(revised.adminApproval,'');
assert.equal(revised.revisions[0].note,'Change the design');
assert.equal(revised.submissions.length,0);
assert.equal((await call({action:'approve',id:1,role:'admin'})).status,409);
assert.equal((await call({action:'reject',id:1,userId:2,note:'Change the design'})).status,409);
globalThis.taskSession={userId:2,isAdmin:false,roleLabel:'Designer',displayName:'Worker'};
assert.equal((await call({action:'submit',id:1,submissionMethod:'flash_drive'})).status,200);
globalThis.taskSession={userId:4,isAdmin:false,roleLabel:'Designer',displayName:'Other'};
const resubmitted=await call({action:'submit',id:1,submissionMethod:'flash_drive'});
assert.equal(resubmitted.status,200);
assert.equal((await resubmitted.json()).tasks[0].status,'review');
assert.deepEqual([...new Set(globalThis.taskNotices.at(-1).ids)].sort(),[1]);
assert.equal(globalThis.taskNotices.at(-1).data.title,'Task awaiting Account Manager review');
await db.prepare("UPDATE agency_tasks SET plan_slot='1/2026/11/1' WHERE id=1").run();
globalThis.taskSession={userId:1,isAdmin:false,roleLabel:'Account Manager',displayName:'Creator'};
assert.equal((await call({action:'reject',id:1,userId:2,note:'Monthly plan revisions'})).status,200);
assert.deepEqual(globalThis.taskNotices.at(-1).ids,[2]);
assert.ok(globalThis.taskNotices.at(-1).data.message.includes('Monthly plan revisions'));
assert.equal(globalThis.taskNotices.at(-1).data.targetView,'standard-tasks');
globalThis.taskSession={userId:2,isAdmin:false,roleLabel:'Designer',displayName:'Worker'};
assert.equal((await call({action:'submit',id:1,submissionMethod:'flash_drive'})).status,200);
assert.deepEqual([...new Set(globalThis.taskNotices.at(-1).ids)].sort(),[1]);
assert.equal(globalThis.taskNotices.at(-1).data.targetView,'standard-tasks');
assert.equal(globalThis.taskNotices.at(-1).data.title,'Task awaiting Account Manager review');
// An administrator-created task still requires two ordered actions.
await db.prepare("UPDATE agency_tasks SET created_by_user_id=3,creator_approval='',admin_approval='',status='submitted' WHERE id=1").run();
globalThis.taskSession={userId:3,isAdmin:true,roleLabel:'Administrator',displayName:'Admin'};
assert.equal((await call({action:'approve',id:1,role:'admin'})).status,409);
assert.equal((await call({action:'approve',id:1,role:'creator'})).status,200);
assert.equal((await call({action:'approve',id:1,role:'admin'})).status,200);


// Combined month view includes ordinary and plan tasks without leaking other employees' work.
await db.prepare('CREATE TABLE portal_planners(user_id INTEGER)').run();
await db.prepare("INSERT INTO agency_tasks(id,title,start_at,deadline_at,assigned_user_id,created_by_user_id,created_at,assigned_user_name,created_by_name) VALUES(10,'November regular','2026-11-01T11:00','2026-11-02T20:00',2,1,'2026-11-02','Worker','Creator'),(11,'Other month','2026-12-01T11:00','2026-12-02T20:00',2,1,'2026-12-01','Worker','Creator'),(12,'Private task','2026-11-01T11:00','2026-11-02T20:00',4,3,'2026-11-03','Other','Admin')").run();
let monthly=await app.getTasksState({userId:2,isAdmin:false,roleLabel:'Designer'},'all:2026-11');
assert.deepEqual(monthly.tasks.map(t=>t.id).sort((a,b)=>a-b),[1,10]);
monthly=await app.getTasksState({userId:3,isAdmin:true,roleLabel:'Administrator'},'all:2026-11');
assert.equal(monthly.tasks.length,3);
assert.ok(monthly.tasks.findIndex(t=>t.id===12)<monthly.tasks.findIndex(t=>t.id===10));
assert.deepEqual((await app.getTasksState({userId:3,isAdmin:true,roleLabel:'Administrator'},'2026-11')).tasks.map(t=>t.id),[1]);
});
