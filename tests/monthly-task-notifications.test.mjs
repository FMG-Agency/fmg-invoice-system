import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

test('monthly task assignment notifications cover manual and recurring plans without calendar duplicates', async t => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work', { recursive: true });
  const bundle = new URL('../work/monthly-task-notifications-test.mjs', import.meta.url);
  const mocks = {
    'auth-server': 'export const getSession=()=>globalThis.monthlyNotificationViewer; export const requirePermission=()=>null;',
    'client-accounts': 'export const ensureClientAccountsDatabase=()=>{}; export const ensureClientTransactionSign=()=>{}; export const getClientAccount=id=>({client:{id},invoices:[],summaries:[]});',
    'client-portal-finance': 'export const getClientPortalFinance=async(clientId,year)=>({financials:{year,accounts:[]},years:[],invoicePosting:new Map()});',
  };
  await build({
    stdin: { contents: "export * from './app/api/client-portal/route'; export { database, closeTestDatabase } from './app/lib/database'; export { prepareStandardMonth } from './app/lib/standard-tasks';", resolveDir: process.cwd() },
    outfile: fileURLToPath(bundle), bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{ name: 'monthly-notification-fixture', setup(api) {
      api.onResolve({ filter: /\/(auth-server|client-accounts|client-portal-finance)$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'mock' }));
      api.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path] }));
      api.onLoad({ filter: /[\\/]app[\\/]lib[\\/]database\.ts$/ }, async args => ({ contents: await readFile(args.path, 'utf8') + '\nexport const closeTestDatabase=()=>client?.close();', loader: 'ts', resolveDir: path.dirname(args.path) }));
    } }],
  });
  const { database: db, POST, prepareStandardMonth, closeTestDatabase } = await import(bundle.href);
  t.after(closeTestDatabase);
  const fields = 'name company_name owner_name phone email address notes agency_key lifecycle_status activity start_date payment_schedule monthly_fee contract_status relationship_stage created_at updated_at'.split(' ');
  await db.prepare('CREATE TABLE clients(id INTEGER PRIMARY KEY,' + fields.map(f => f + ' TEXT').join(',') + ')').run();
  await db.prepare('CREATE TABLE documents(client_id INTEGER,date TEXT,type TEXT)').run();
  await db.prepare('CREATE TABLE employees(id INTEGER PRIMARY KEY,title TEXT)').run();
  await db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,username TEXT,display_name TEXT,role_label TEXT,is_admin INTEGER,active INTEGER,employee_id INTEGER,client_id INTEGER)').run();
  await db.prepare("INSERT INTO clients(id,name,lifecycle_status) VALUES(1,'Fixture Brand','active'),(2,'Inactive Brand','inactive')").run();
  await db.prepare("INSERT INTO auth_users(id,username,display_name,role_label,is_admin,active) VALUES(1,'admin','Admin','Administrator',1,1),(2,'hana','Hana','Account Manager',0,1),(3,'subadmin','Sub Admin','Sub Admin',1,1),(7,'inactive','Inactive Admin','Administrator',1,0),(8,'client','Client Admin','Client Owner',1,1),(4,'designer','Designer','Graphic Designer',0,1),(5,'video','Video','Videographer',0,1),(6,'designer2','Designer Two','Graphic Designer',0,1)").run();
  await db.prepare('UPDATE auth_users SET client_id=1 WHERE id=8').run();
  const login = (userId, roleLabel) => { globalThis.monthlyNotificationViewer = { userId, roleLabel, isAdmin: userId === 1, clientId: null, displayName: roleLabel }; };
  const post = data => POST(new Request('https://fixture/api/client-portal', { method: 'POST', body: JSON.stringify({ year: 2026, clientId: 1, ...data }) }));
  login(1, 'Administrator');
  assert.equal((await post({ action: 'manager', managerId: 2 })).status, 200);
  login(2, 'Account Manager');
  const schedule = { action: 'schedule', month: 11, part: 1, designerId: 4, startAt: '2026-11-12T11:00', deadlineAt: '2026-11-13T19:00', data: { title: 'Monthly design and video', details: 'Create the monthly content', assignedUserId: 4, additionalUserIds: [5, 4], startAt: '2026-11-12T11:00', deadlineAt: '2026-11-13T19:00' } };
  const taskFor = slot => db.prepare('SELECT * FROM agency_tasks WHERE plan_slot=?').bind(slot).first();
  const notices = id => db.prepare('SELECT user_id,type,target_view,entity_id,message FROM system_notifications WHERE entity_id=? ORDER BY id').bind(id).all().then(result => result.results);

  await t.test('manual schedule and reschedule notify every current assignee with the monthly target', async () => {
    assert.equal((await post(schedule)).status, 200);
    const task = await taskFor('1/2026/11/1');
    let sent = await notices(task.id);
    assert.deepEqual(sent.map(n => n.user_id), [4, 5, 1, 3]);
    assert.ok(sent.every(n => n.type === 'task_assigned' && n.target_view === 'standard-tasks'));
    assert.ok(sent.every(n => n.message.includes('2026-11-13 19:00')));
    assert.deepEqual(JSON.parse(task.assigned_users_json).map(person => person.id), [4, 5]);
    assert.equal(task.created_by_user_id, 2);
    assert.equal(task.creator_approval, '');
    assert.equal(task.admin_approval, '');
    assert.equal((await post({ ...schedule, deadlineAt: '2026-11-14T19:00' })).status, 200);
    sent = await notices(task.id);
    assert.deepEqual(sent.map(n => n.user_id), [4, 5, 1, 3, 4, 5, 1, 3]);
    assert.ok(sent.slice(4).every(n => n.message.includes('2026-11-14 19:00')));
  });

  await t.test('recurring generation notifies all assignees once even when two calendars load together', async () => {
    await Promise.all([prepareStandardMonth('2026-12'), prepareStandardMonth('2026-12')]);
    await prepareStandardMonth('2026-12');
    const task = await taskFor('1/2026/12/1');
    assert.equal(task.plan_generated, '1');
    const sent = await notices(task.id);
    assert.deepEqual(sent.map(n => n.user_id), [4, 5, 1, 3]);
    assert.ok(sent.every(n => n.target_view === 'standard-tasks' && n.type === 'task_assigned'));
    assert.ok(sent.every(n => n.message.includes('2026-12-14 19:00')));
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM agency_tasks WHERE plan_slot='1/2026/12/1'").first()).n, 1);
  });

  await t.test('skipped months and inactive clients generate no tasks or notices', async () => {
    const before = (await db.prepare('SELECT COUNT(*) AS n FROM system_notifications').first()).n;
    await db.prepare("INSERT INTO skipped_plan_months(slot) VALUES('1/2027/1/1')").run();
    await prepareStandardMonth('2027-01');
    assert.equal(await taskFor('1/2027/1/1'), null);
    await db.prepare("UPDATE clients SET lifecycle_status='inactive' WHERE id=1").run();
    await prepareStandardMonth('2027-02');
    assert.equal(await taskFor('1/2027/2/1'), null);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM system_notifications').first()).n, before);
    await db.prepare("UPDATE clients SET lifecycle_status='active' WHERE id=1").run();
  });

  await t.test('legacy single-assignee templates still notify the primary employee', async () => {
    await db.prepare("INSERT INTO agency_tasks(plan_slot,title,start_at,deadline_at,assigned_user_id,assigned_user_name,created_by_user_id,created_by_name) VALUES('1/2026/11/2','Legacy monthly plan','2026-11-20T11:00','2026-11-21T19:00',6,'Designer Two',2,'Hana')").run();
    await prepareStandardMonth('2026-12');
    const task = await taskFor('1/2026/12/2');
    assert.deepEqual((await notices(task.id)).map(n => n.user_id), [6, 1, 3]);
    const original = await taskFor('1/2026/12/1');
    assert.equal((await notices(original.id)).length, 4);
  });

  await t.test('a delivered plan rejects rescheduling without sending assignment notifications', async () => {
    const task = await taskFor('1/2026/11/1');
    const before = (await notices(task.id)).length;
    await db.prepare("UPDATE agency_tasks SET status='submitted' WHERE id=?").bind(task.id).run();
    assert.equal((await post(schedule)).status, 409);
    assert.equal((await notices(task.id)).length, before);
  });

  await t.test('admin assignment overlap is deduplicated, while actor and ineligible admins are excluded', async () => {
    login(1, 'Administrator');
    const adminSchedule = { ...schedule, year: 2027, month: 3, part: 2, startAt: '2027-03-12T11:00', deadlineAt: '2027-03-13T19:00', data: { ...schedule.data, additionalUserIds: [3, 3] } };
    assert.equal((await post(adminSchedule)).status, 200);
    const manual = await taskFor('1/2027/3/2');
    assert.deepEqual((await notices(manual.id)).map(n => n.user_id), [4, 3]);
    assert.deepEqual(JSON.parse(manual.assigned_users_json).map(person => person.id), [4, 3]);
    assert.equal(manual.created_by_user_id, 1);
    await prepareStandardMonth('2027-04');
    const recurring = await taskFor('1/2027/4/2');
    assert.deepEqual((await notices(recurring.id)).map(n => n.user_id), [4, 3, 1]);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM system_notifications WHERE user_id IN (7,8)').first()).n, 0);
  });
});
