import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

test('task timing presets calculate Cairo deadlines and keep historical schedules stable', async t => {
  // Isolated SQLite only. Never load .env.local, connect to production, or send a device push.
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work', { recursive: true });
  const output = new URL('../work/task-timing-test.mjs', import.meta.url);
  const mocks = {
    'auth-server': `
      export async function ensureAuthDatabase() {}
      export async function getSession() { return globalThis.timingSession; }
      export async function requirePermission(request, permission) {
        const session = await getSession(request);
        if (!session) return Response.json({error:'Authentication required.'}, {status:401});
        return session.isAdmin || session.permissions?.includes(permission) ? null : Response.json({error:'Access denied.'}, {status:403});
      }`,
    'notifications': `
      export async function notifyUsers(ids, data) { globalThis.timingNotices.push({ids,data}); }
      export async function administratorUserIds() { return [1]; }
      export async function workflowRecipientUserIds() { return []; }`,
    'client-accounts': 'export const ensureClientAccountsDatabase=()=>{}; export const ensureClientTransactionSign=()=>{}; export const getClientAccount=id=>({client:{id},invoices:[],summaries:[]});',
    'client-portal-finance': 'export const getClientPortalFinance=async(clientId,year)=>({financials:{year,accounts:[]},years:[],invoicePosting:new Map()});',
  };
  await build({
    stdin: { contents: `
      export {GET as getPresets,POST as postPreset} from './app/api/task-presets/route';
      export {POST as postTask} from './app/api/tasks/route';
      export {POST as postPortal} from './app/api/client-portal/route';
      export {database,closeTestDatabase} from './app/lib/database';
      export {ensureTasksDatabase,getTasksState} from './app/lib/tasks';
      export {prepareStandardMonth} from './app/lib/standard-tasks';
      export * from './app/lib/task-timing';`, resolveDir: process.cwd() },
    outfile: fileURLToPath(output), bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{name:'isolated-timing-fixture',setup(api) {
      api.onResolve({filter:/\/(auth-server|notifications|client-accounts|client-portal-finance)$/}, args => ({path:args.path.split('/').at(-1),namespace:'timing-fixture'}));
      api.onLoad({filter:/.*/,namespace:'timing-fixture'}, args => ({contents:mocks[args.path]}));
      api.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/}, async args => ({contents:await readFile(args.path,'utf8')+'\nexport const closeTestDatabase=()=>client?.close();',loader:'ts',resolveDir:path.dirname(args.path)}));
    }}],
  });
  const app = await import(output.href + '?run=' + Date.now()), db = app.database;
  globalThis.timingNotices = [];
  t.after(() => { app.closeTestDatabase(); delete globalThis.timingSession; delete globalThis.timingNotices; });
  const clientFields = 'name company_name owner_name phone email address notes agency_key lifecycle_status activity start_date payment_schedule monthly_fee contract_status relationship_stage created_at updated_at'.split(' ');
  await db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,' + clientFields.map(field => field+' TEXT').join(',') + ')').run();
  await db.prepare('CREATE TABLE documents(client_id INTEGER,date TEXT,type TEXT)').run();
  await db.prepare('CREATE TABLE employees(id INTEGER PRIMARY KEY,title TEXT)').run();
  await db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,username TEXT,display_name TEXT,role_label TEXT,is_admin INTEGER,active INTEGER,employee_id INTEGER,client_id INTEGER)').run();
  await db.prepare("INSERT INTO clients(id,name,lifecycle_status) VALUES(1,'Timing Fixture Brand','active')").run();
  await db.prepare(`INSERT INTO auth_users(id,username,display_name,role_label,is_admin,active,client_id) VALUES
    (1,'admin','Admin','Administrator',1,1,NULL),
    (2,'hana','Hana','Account Manager',0,1,NULL),
    (3,'designer','Designer','Graphic Designer',0,1,NULL),
    (4,'portal','Client Admin','Client Owner',1,1,1),
    (5,'planner','Planner','Content Creator',0,1,NULL)`).run();
  await app.ensureTasksDatabase();
  const roles = {1:'Administrator',2:'Account Manager',3:'Graphic Designer',4:'Client Owner',5:'Content Creator'};
  const login = (id, permissions=['tasks','client_portal']) => {
    globalThis.timingSession = id ? {userId:id,username:id===2?'hana':'fixture-'+id,displayName:roles[id],roleLabel:roles[id],isAdmin:[1,4].includes(id),clientId:id===4?1:null,employeeId:null,permissions} : null;
  };
  const request = (url, body) => new Request('https://fixture.invalid'+url, body === undefined ? undefined : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const presets = () => app.getPresets(request('/api/task-presets'));
  const changePreset = body => app.postPreset(request('/api/task-presets',body));
  const changeTask = body => app.postTask(request('/api/tasks',body));
  const changePortal = body => app.postPortal(request('/api/client-portal',body));
  const success = async responsePromise => {
    const response = await responsePromise, data = await response.json();
    assert.equal(response.status,200,JSON.stringify(data));
    return data;
  };
  const savedTask = id => db.prepare('SELECT * FROM agency_tasks WHERE id=?').bind(id).first();
  let design, plan, custom;

  await t.test('continuous minutes cross midnight, months, years and the Cairo daylight-saving change', () => {
    const calculate = app.taskDeadlineFromDuration;
    assert.equal(calculate('2026-12-29T23:30',120),'2026-12-30T01:30');
    assert.equal(calculate('2026-12-31T23:30',180),'2027-01-01T02:30');
    assert.equal(calculate('2028-02-29T23:30',90),'2028-03-01T01:00');
    assert.equal(calculate('2026-04-23T23:30',120),'2026-04-24T02:30');
    // The browser/host timezone must not alter the agency's Cairo schedule.
    const originalZone = process.env.TZ;
    try {
      for (const zone of ['UTC','America/Los_Angeles','Asia/Tokyo']) {
        process.env.TZ = zone;
        assert.equal(calculate('2026-12-29T11:00',480),'2026-12-29T19:00');
      }
    } finally {
      if (originalZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalZone;
    }
  });

  await t.test('invalid dates and durations cannot create a calculated deadline', () => {
    for (const start of ['', 'tomorrow', '2026-02-30T11:00', '2026-12-29T25:00']) assert.equal(app.taskDeadlineFromDuration(start,60),'');
    for (const duration of [0,-1,0.5,NaN,Infinity,43201]) assert.equal(app.taskDeadlineFromDuration('2026-12-29T11:00',duration),'');
    assert.equal(app.taskDeadlineFromDuration('2026-12-29T11:00',1),'2026-12-29T11:01');
    assert.equal(app.parseTaskTiming('{}').mode,'manual');
    assert.equal(app.parseTaskTiming('broken historical value').mode,'manual');
  });

  await t.test('only internal admins can manage presets while task creators can select them', async () => {
    login(null);
    assert.equal((await presets()).status,401);
    assert.equal((await changePreset({action:'create',name:'Unauthorized',durationMinutes:60})).status,401);
    login(3);
    assert.equal((await presets()).status,403);
    assert.equal((await changePreset({action:'create',name:'Unauthorized',durationMinutes:60})).status,403);
    login(4);
    assert.equal((await presets()).status,403);
    assert.equal((await changePreset({action:'create',name:'Client-owned',durationMinutes:60})).status,403);
    login(2,[]);
    assert.equal((await presets()).status,403);
    login(2);
    let state = await success(presets());
    assert.equal(state.canManage,false);
    assert.deepEqual(Object.fromEntries(state.presets.map(row=>[row.name,row.durationMinutes])),{Plan:480,Editing:120,Design:180,'Video Edit':360});
    design = state.presets.find(row=>row.name==='Design');
    plan = state.presets.find(row=>row.name==='Plan');
    assert.equal((await changePreset({action:'update',id:design.id,name:'Design',durationMinutes:30})).status,403);
    login(1);
    state = await success(presets());
    assert.equal(state.canManage,true);
    assert.equal((await success(presets())).presets.length,4);
    globalThis.timingSession.preview = {userId:1};
    assert.equal((await success(presets())).canManage,false);
    assert.equal((await changePreset({action:'create',name:'Preview write',durationMinutes:60})).status,403);
    // An explicitly permitted planner may use presets even without an Account Manager title.
    await db.prepare('INSERT OR IGNORE INTO portal_planners(user_id) VALUES(5)').run();
    login(5);
    assert.equal((await success(presets())).canManage,false);
    assert.equal((await changePreset({action:'create',name:'Planner write',durationMinutes:60})).status,403);
  });

  await t.test('admins can save custom durations; invalid and duplicate entries leave the library intact', async () => {
    login(1);
    let state = await success(changePreset({action:'create',name:'  Animation  ',durationMinutes:90}));
    custom = state.presets.find(row=>row.name==='Animation');
    assert.ok(custom);
    assert.equal(custom.durationMinutes,90);
    for (const duration of [0,-30,0.5,43201]) assert.equal((await changePreset({action:'create',name:'Invalid duration',durationMinutes:duration})).status,400);
    assert.equal((await changePreset({action:'create',name:'   ',durationMinutes:30})).status,400);
    assert.equal((await changePreset({action:'create',name:'  dEsIgN  ',durationMinutes:30})).status,409);
    assert.equal((await changePreset({action:'update',id:custom.id,name:'Plan',durationMinutes:60})).status,409);
    assert.equal((await changePreset({action:'update',id:999999,name:'Unavailable',durationMinutes:60})).status,404);
    state = await success(presets());
    assert.equal(state.presets.length,5);
    assert.equal(state.presets.find(row=>row.id===custom.id).durationMinutes,90);
  });

  let regularId, originalTiming;
  const draft = {title:'Timing fixture task',details:'A fixture to validate saved durations',startAt:'2026-12-29T23:30',deadlineAt:'2026-12-29T23:31',assignedUserId:3};
  const timingFor = (preset, override={}) => ({mode:'duration',presetId:preset.id,presetName:preset.name,durationMinutes:preset.durationMinutes,...override});

  await t.test('regular creation uses the stored preset and not a forged duration or submitted deadline', async () => {
    login(2);
    const state = await success(changeTask({action:'create',data:{...draft,timing:timingFor(design,{presetName:'Forged',durationMinutes:1})}}));
    const task = state.tasks.find(row=>row.title===draft.title);
    assert.ok(task);
    regularId = task.id;
    assert.equal(task.deadlineAt,'2026-12-30T02:30');
    assert.deepEqual(task.timing,timingFor(design));
    originalTiming = task.timing;
    const stored = await savedTask(regularId);
    assert.deepEqual(JSON.parse(stored.timing_json),task.timing);
    assert.equal(stored.created_by_user_id,2);
    assert.equal(stored.assigned_user_id,3);
    assert.equal(stored.creator_approval,'');
    assert.equal(stored.admin_approval,'');
    assert.match(globalThis.timingNotices.at(-1).data.message,/2026-12-30 02:30/);
    assert.ok(globalThis.timingNotices.at(-1).ids.includes(1));
  });

  await t.test('changing a preset preserves old tasks and saved snapshots until explicitly reapplied', async () => {
    login(1);
    await success(changePreset({action:'update',id:design.id,name:'Design',durationMinutes:240}));
    assert.equal((await success(presets())).presets.find(row=>row.id===design.id).durationMinutes,240);
    assert.equal((await savedTask(regularId)).deadline_at,'2026-12-30T02:30');
    assert.equal(JSON.parse((await savedTask(regularId)).timing_json).durationMinutes,180);
    login(2);
    const startAt = '2026-12-30T10:00';
    let state = await success(changeTask({action:'update',id:regularId,data:{...draft,startAt,deadlineAt:'2026-12-30T10:01',timing:originalTiming}}));
    let task = state.tasks.find(row=>row.id===regularId);
    assert.equal(task.deadlineAt,'2026-12-30T13:00');
    assert.equal(task.timing.durationMinutes,180);
    state = await success(changeTask({action:'update',id:regularId,data:{...draft,startAt,deadlineAt:'2026-12-30T10:01',timing:{...originalTiming,durationMinutes:240}}}));
    task = state.tasks.find(row=>row.id===regularId);
    assert.equal(task.deadlineAt,'2026-12-30T14:00');
    assert.equal(task.timing.durationMinutes,240);
    state = await success(changeTask({action:'create',data:{...draft,title:'New preset duration',timing:originalTiming}}));
    assert.equal(state.tasks.find(row=>row.title==='New preset duration').deadlineAt,'2026-12-30T03:30');
  });

  await t.test('manual overrides and legacy task payloads retain their explicit deadlines', async () => {
    login(2);
    let state = await success(changeTask({action:'update',id:regularId,data:{...draft,deadlineAt:'2026-12-31T12:00',timing:{...originalTiming,mode:'manual'}}}));
    const manual = state.tasks.find(row=>row.id===regularId);
    assert.equal(manual.deadlineAt,'2026-12-31T12:00');
    assert.equal(manual.timing.mode,'manual');
    state = await success(changeTask({action:'create',data:{...draft,title:'Legacy manual task',deadlineAt:'2027-01-02T16:00'}}));
    const legacy = state.tasks.find(row=>row.title==='Legacy manual task');
    assert.equal(legacy.deadlineAt,'2027-01-02T16:00');
    assert.equal(legacy.timing.mode,'manual');
    const countBefore = (await db.prepare('SELECT COUNT(*) AS n FROM agency_tasks').first()).n;
    assert.equal((await changeTask({action:'create',data:{...draft,timing:{...originalTiming,presetId:999999}}})).status,400);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM agency_tasks').first()).n,countBefore);
  });

  await t.test('monthly scheduling and recurring months reuse duration snapshots without changing approvals or recipients', async () => {
    login(1);
    await success(changePortal({action:'manager',clientId:1,year:2026,managerId:2}));
    login(2);
    const data = {...draft,title:'Timed monthly plan',startAt:'2026-11-30T22:30',deadlineAt:'2026-11-30T22:31',timing:timingFor(plan)};
    await success(changePortal({action:'schedule',clientId:1,year:2026,month:11,part:1,designerId:3,startAt:data.startAt,deadlineAt:data.deadlineAt,data}));
    const monthly = await db.prepare("SELECT * FROM agency_tasks WHERE plan_slot='1/2026/11/1'").first();
    assert.equal(monthly.deadline_at,'2026-12-01T06:30');
    assert.equal(JSON.parse(monthly.timing_json).durationMinutes,480);
    assert.equal(monthly.created_by_user_id,2);
    assert.equal(monthly.assigned_user_id,3);
    assert.equal(globalThis.timingNotices.at(-1).data.targetView,'standard-tasks');
    assert.match(globalThis.timingNotices.at(-1).data.message,/2026-12-01 06:30/);
    login(1);
    await success(changePreset({action:'update',id:plan.id,name:'Plan',durationMinutes:600}));
    const noticesBefore = globalThis.timingNotices.length;
    await app.prepareStandardMonth('2026-12');
    await app.prepareStandardMonth('2026-12');
    const repeated = await db.prepare("SELECT * FROM agency_tasks WHERE plan_slot='1/2026/12/1'").first();
    assert.equal(repeated.start_at,'2026-12-30T22:30');
    assert.equal(repeated.deadline_at,'2026-12-31T06:30');
    assert.equal(repeated.plan_generated,'1');
    assert.deepEqual(JSON.parse(repeated.timing_json),JSON.parse(monthly.timing_json));
    assert.equal(repeated.creator_approval,'');
    assert.equal(repeated.admin_approval,'');
    assert.equal(globalThis.timingNotices.length,noticesBefore+1);
    assert.deepEqual([...new Set(globalThis.timingNotices.at(-1).ids)].sort(),[1,3]);
  });
});
