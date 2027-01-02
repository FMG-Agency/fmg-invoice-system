import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';

const savedEnv = Object.fromEntries(['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'].map(key => [key, process.env[key]]));
const closers = [];
let fixtureNumber = 0;

before(async () => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  await mkdir('work', { recursive: true });
  const mocks = {
    'standard-tasks': 'export async function prepareStandardMonth(month) { globalThis.taskListEffects.prepared.push(month); }',
    'client-portal': 'export async function ensureClientPortalDatabase() { globalThis.taskListEffects.portalInitializations++; }',
    notifications: 'export async function notifyUsers(ids,data) { globalThis.taskListEffects.notifications.push({ids,data}); } export async function administratorUserIds() { return [1]; } export async function workflowRecipientUserIds() { return []; }',
    trash: "export async function archiveStatement() { throw new Error('Unexpected archive operation in task list tests'); }",
  };
  await build({
    stdin: { contents: `export { GET, POST } from './app/api/tasks/route'; export { ensureAuthDatabase, createSession } from './app/lib/auth-server'; export { ensureTasksDatabase } from './app/lib/tasks'; export { database, closeTaskListFixture } from './app/lib/database';`, resolveDir: process.cwd() },
    outfile: 'work/task-list-access-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{ name: 'isolated-task-list', setup(api) {
      api.onResolve({ filter: /\/(standard-tasks|client-portal|notifications|trash)$/ }, args => ({ path: args.path.split('/').at(-1), namespace: 'task-list-fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'task-list-fixture' }, args => ({ contents: mocks[args.path] }));
      api.onLoad({ filter: /[\\/]app[\\/]lib[\\/]database\.ts$/ }, async ({ path }) => ({ contents: (await readFile(path, 'utf8')) + '\nexport function closeTaskListFixture(){client?.close();client=null;}\n', loader: 'ts' }));
    } }],
  });
});

after(() => {
  for (const close of closers) close();
  for (const [key, value] of Object.entries(savedEnv)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  delete globalThis.taskListEffects;
});

async function fixture() {
  const app = await import(`../work/task-list-access-test.mjs?fixture=${++fixtureNumber}`);
  const db = app.database;
  closers.push(app.closeTaskListFixture);
  globalThis.taskListEffects = { prepared: [], portalInitializations: 0, notifications: [] };
  await app.ensureAuthDatabase();
  await db.batch([
    db.prepare('CREATE TABLE employees(id INTEGER PRIMARY KEY,title TEXT)'),
    db.prepare('CREATE TABLE portal_planners(user_id INTEGER PRIMARY KEY)'),
    db.prepare('CREATE TABLE portal_client_managers(client_id INTEGER,manager_id INTEGER)'),
    db.prepare('CREATE TABLE portal_shared_managers(user_id INTEGER,manager_id INTEGER)'),
    db.prepare('INSERT INTO portal_planners VALUES(6)'),
    db.prepare('INSERT INTO portal_shared_managers VALUES(6,3)'),
    db.prepare('INSERT INTO portal_client_managers VALUES(10,3)'),
  ]);
  const users = [
    [1, 'Admin', 1, null], [2, 'Graphic Designer', 0, null], [3, 'Account Manager', 0, null],
    [4, 'Account Manager', 0, null], [5, 'Operation Manager', 0, null], [6, 'Planner', 0, null],
    [7, 'Client Owner', 1, 10], [8, 'Video Editor', 0, null], [9, 'Disabled', 0, null],
  ];
  for (const [id, role, admin, clientId] of users) await db.prepare(`INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,client_id,permissions_json,active) VALUES(?,?,?,?, 'fixture','fixture',100000,?,?,'["tasks"]',?)`).bind(id, `fixture-${id}`, `User ${id}`, role, admin, clientId, id === 9 ? 0 : 1).run();
  await app.ensureTasksDatabase();
  const task = ({ id, creator = 3, assignee = 2, additional = [], created = '2026-12-01 10:00:00', start = '2026-12-01T11:00', deadline = '2026-12-31T20:00', slot = '', status = 'assigned', review = '' }) => db.prepare(`INSERT INTO agency_tasks(id,title,details,start_at,deadline_at,assigned_user_id,assigned_user_name,created_by_user_id,created_by_name,assigned_users_json,created_at,plan_slot,status,review_required,individual_tracking) VALUES(?,?, 'Task fixture details',?,?,?,'Assignee',?,'Creator',?,?,?,?,?,'1')`).bind(id, `Task ${id}`, start, deadline, assignee, creator, JSON.stringify(additional.map(userId => ({ id: userId, displayName: `User ${userId}`, roleLabel: 'Team Member' }))), created, slot, status, review);
  await db.batch([
    task({ id: 10, created: '2025-02-01 10:00:00', start: '2025-02-01T11:00', deadline: '2025-02-02T20:00', status: 'submitted' }),
    task({ id: 11, created: '2026-11-01 10:00:00', start: '2026-11-01T11:00', deadline: '2026-11-30T20:00', slot: '10/2026/11/1', additional: [2, 8], status: 'submitted', review: '1' }),
    task({ id: 12, creator: 4, additional: [2, 6], created: '2027-01-01 10:00:00', start: '2027-01-01T11:00', deadline: '2027-01-31T20:00' }),
    task({ id: 13, creator: 4, assignee: 8, created: '2027-01-02 10:00:00', start: '2027-01-01T11:00', deadline: '2027-01-31T20:00', slot: '20/2027/1/1' }),
    task({ id: 14, assignee: 8, created: '2027-01-03 10:00:00', start: '2027-01-01T11:00', deadline: '2027-01-31T20:00', slot: '10/2027/1/1' }),
    task({ id: 15, creator: 4, assignee: 8, created: '2024-01-01 10:00:00', start: '2024-01-01T11:00', deadline: '2024-01-02T20:00' }),
    task({ id: 16, assignee: 8, additional: [2], created: '2028-01-01 10:00:00', start: '2028-01-01T11:00', deadline: '2028-01-31T20:00', slot: '10/2028/1/1' }),
    task({ id: 17, creator: 2, assignee: 8, created: '2026-02-01 10:00:00' }),
    task({ id: 18, created: '2026-11-01 10:00:00' }),
  ]);
  const cookies = {};
  for (const [id] of users) cookies[id] = (await app.createSession(new Request('https://fixture.invalid'), id)).split(';')[0];
  const request = (userId, query = 'view=list', body, extraCookie = '') => new Request(`https://fixture.invalid/api/tasks${query ? '?' + query : ''}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { cookie: (cookies[userId] || '') + extraCookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const get = async (userId, query, extraCookie) => {
    const response = await app.GET(request(userId, query, undefined, extraCookie));
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  return { app, db, task, request, get, rows: async () => (await db.prepare('SELECT * FROM agency_tasks ORDER BY id').all()).results };
}

const ids = state => state.tasks.map(task => task.id);

test('list mode includes all authorized regular and monthly tasks across years in deterministic oldest-first order', async () => {
  const f = await fixture();
  const before = await f.rows();
  const employee = await f.get(2);
  assert.deepEqual(ids(employee), [10, 17, 11, 18, 12, 16]);
  assert.equal(employee.tasks.find(task => task.id === 11).status, 'review');
  assert.equal(employee.tasks.find(task => task.id === 10).status, 'submitted');
  assert.equal(employee.tasks.find(task => task.id === 16).planTask, true);
  assert.equal(employee.tasks.find(task => task.id === 16).assignedUserId, 8, 'Secondary assignees retain access to their monthly tasks');
  assert.deepEqual(ids(await f.get(2, 'view=list&month=2027-01&userId=8&scope=all')), ids(employee), 'Calendar and forged scope parameters cannot narrow or expand explicit list authorization');
  assert.deepEqual(ids(await f.get(3)), [10, 11, 18, 14, 16]);
  assert.deepEqual(ids(await f.get(4)), [15, 12, 13]);
  assert.deepEqual(ids(await f.get(6)), [12], 'Shared-client planner visibility does not expand the personal task list');
  for (const userId of [1, 5]) assert.deepEqual(ids(await f.get(userId)), [15, 10, 17, 11, 18, 12, 13, 14, 16]);
  assert.deepEqual(await f.rows(), before, 'Reading all periods must not change task rows');
  assert.deepEqual(globalThis.taskListEffects, { prepared: [], portalInitializations: 0, notifications: [] }, 'List reads must not generate future monthly tasks or notifications');
});

test('task list keeps real login, client and account-preview restrictions', async () => {
  const f = await fixture();
  for (const userId of [null, 9]) assert.equal((await f.app.GET(f.request(userId))).status, 401);
  assert.equal((await f.app.GET(f.request(7))).status, 403, 'A client cannot gain staff access even with stored tasks/admin flags');
  assert.deepEqual(ids(await f.get(1, 'view=list', '; fmg_account_view=2')), ids(await f.get(2)));
  const previewMutation = await f.app.POST(f.request(1, 'view=list', { action: 'submit', id: 18, submissionMethod: 'flash_drive' }, '; fmg_account_view=2'));
  assert.equal(previewMutation.status, 401);
  const unauthorized = await f.app.POST(f.request(2, 'view=list', { action: 'submit', id: 13, submissionMethod: 'flash_drive' }));
  assert.equal(unauthorized.status, 403);
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM task_submissions').first()).count, 0);
});

test('legacy regular and calendar views retain their existing selection, order and planner expansion', async () => {
  const f = await fixture();
  assert.deepEqual(ids(await f.get(2, '')), [12, 18, 17, 10]);
  assert.deepEqual(ids(await f.get(2, 'month=2026-11')), [11]);
  assert.deepEqual(ids(await f.get(2, 'month=2026-11&view=all')), [11]);
  assert.deepEqual(ids(await f.get(6, 'month=2027-01')), [14]);
  assert.deepEqual(ids(await f.get(6, 'month=2027-01&view=all')), [14, 12]);
  assert.deepEqual(globalThis.taskListEffects.prepared, ['2026-11', '2026-11', '2027-01', '2027-01']);
  assert.equal(globalThis.taskListEffects.portalInitializations, 4);
  assert.deepEqual(ids(await f.get(2, 'month=bad&view=all')), [12, 18, 17, 10]);
});

test('explicit list returns more than 1000 authorized tasks while legacy requests keep their limit', async () => {
  const f = await fixture();
  await f.db.batch(Array.from({ length: 1005 }, (_, index) => f.task({ id: 100 + index, created: '2026-12-05 10:00:00' })));
  const list = await f.get(2);
  assert.equal(list.tasks.length, 1011);
  assert.deepEqual(ids(list).slice(0, 4), [10, 17, 11, 18]);
  assert.deepEqual(ids(list).slice(4, 1009), Array.from({ length: 1005 }, (_, index) => 100 + index));
  assert.deepEqual(ids(list).slice(-2), [12, 16]);
  assert.equal((await f.get(2, '')).tasks.length, 1000);
  assert.ok(!list.tasks.some(task => [13, 14, 15].includes(task.id)));
});

test('list-mode mutations return the complete list without preparing a calendar or loosening task actions', async () => {
  const f = await fixture();
  const sent = await f.app.POST(f.request(2, 'view=list&month=2027-01', { action: 'submit', id: 16, submissionMethod: 'flash_drive', submissionNotes: 'Delivered video' }));
  assert.equal(sent.status, 200, await sent.clone().text());
  const afterSubmission = await sent.json();
  assert.deepEqual(ids(afterSubmission), [10, 17, 11, 18, 12, 16]);
  assert.equal(afterSubmission.tasks.find(task => task.id === 16).submissions[0].userId, 2);
  assert.equal(afterSubmission.tasks.find(task => task.id === 16).status, 'assigned', 'Other assignees can still deliver their own part');
  const created = await f.app.POST(f.request(3, 'view=list', { action: 'create', data: { title: 'New regular task', details: 'Creation preserves the all-period response', assignedUserId: 2, startAt: '2027-01-02T11:00', deadlineAt: '2027-01-03T20:00' } }));
  assert.equal(created.status, 200, await created.clone().text());
  const managerState = await created.json();
  assert.equal(managerState.tasks.length, 6);
  assert.equal(managerState.tasks.filter(task => task.planTask).length, 3);
  assert.ok(managerState.tasks.some(task => task.title === 'New regular task'));
  assert.ok(managerState.tasks.every(task => task.createdByUserId === 3));
  assert.deepEqual(globalThis.taskListEffects.prepared, []);
  assert.equal(globalThis.taskListEffects.portalInitializations, 0);
  assert.equal(globalThis.taskListEffects.notifications.length, 2);
  assert.equal((await f.app.POST(f.request(2, 'view=list', { action: 'delete', id: 18 }))).status, 403);
});
