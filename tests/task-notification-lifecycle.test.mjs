import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

test('task lifecycle persists each recipient inbox and dispatches device push through both ordered reviews', async t => {
  // Isolated SQLite and mocked push only: never load production environment or send a real notification.
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  process.env.VAPID_PUBLIC_KEY = 'fixture-not-a-key';
  process.env.VAPID_PRIVATE_KEY = 'fixture-not-a-key';
  const output = new URL('../work/task-notification-lifecycle.mjs', import.meta.url);
  await mkdir(new URL('../work/', import.meta.url), { recursive: true });
  await build({
    stdin: { contents: `export { POST } from './app/api/tasks/route'; export { database, closeTestDatabase } from './app/lib/database'; export { ensureTasksDatabase } from './app/lib/tasks'; export { ensureNotificationsDatabase } from './app/lib/notifications';`, resolveDir: process.cwd() },
    outfile: fileURLToPath(output), bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{ name: 'isolated-auth-push-and-close', setup(b) {
      b.onResolve({ filter: /auth-server$/ }, () => ({ path: 'auth', namespace: 'fixture' }));
      b.onResolve({ filter: /^@block65\/webcrypto-web-push$/ }, () => ({ path: 'push', namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: path === 'auth'
        ? `export async function ensureAuthDatabase() {} export async function getSession() { return globalThis.taskLifecycleSession; } export async function requirePermission() { return globalThis.taskLifecycleSession ? null : Response.json({}, { status: 401 }); }`
        : `export async function buildPushPayload(input) { return { method: 'POST', body: input.data }; }` }));
      b.onLoad({ filter: /[\\/]app[\\/]lib[\\/]database\.ts$/ }, async args => ({ contents: await readFile(args.path, 'utf8') + '\nexport function closeTestDatabase() { client?.close(); client = null; }', loader: 'ts' }));
    } }],
  });
  const app = await import(output.href + '?run=' + Date.now()), db = app.database;
  const originalFetch = globalThis.fetch, pushes = [];
  globalThis.fetch = async (endpoint, init) => {
    assert.match(String(endpoint), /^https:\/\/push\.invalid\/user-\d+$/);
    pushes.push({ userId: Number(String(endpoint).split('-').at(-1)), data: JSON.parse(init.body) });
    return new Response('', { status: 201 });
  };
  t.after(() => { globalThis.fetch = originalFetch; delete globalThis.taskLifecycleSession; delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY; app.closeTestDatabase(); });
  await db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,display_name TEXT,username TEXT,role_label TEXT,employee_id INTEGER,client_id INTEGER,active INTEGER,is_admin INTEGER)').run();
  await db.prepare('CREATE TABLE employees(id INTEGER PRIMARY KEY,title TEXT)').run();
  const users = [
    [1, 'Manager', 'Account Manager', 0], [2, 'Designer', 'Designer', 0], [3, 'Admin', 'Administrator', 1],
    [4, 'Editor', 'Video Editor', 0], [5, 'Sub Admin', 'Sub Admin', 1], [6, 'Replacement', 'Designer', 0],
    [7, 'Inactive Admin', 'Administrator', 1], [8, 'Client Admin', 'Client Owner', 1],
  ];
  for (const [id, name, role, admin] of users) await db.prepare('INSERT INTO auth_users VALUES(?,?,?,?,NULL,NULL,1,?)').bind(id, name, `fixture-${id}`, role, admin).run();
  await db.prepare('UPDATE auth_users SET active=0 WHERE id=7').run();
  await db.prepare('UPDATE auth_users SET client_id=99 WHERE id=8').run();
  await app.ensureTasksDatabase(); await app.ensureNotificationsDatabase();
  for (const [id] of users) await db.prepare('INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) VALUES(?,?,?,?)').bind(id, `https://push.invalid/user-${id}`, 'fixture', 'fixture').run();
  const session = id => { const u = users.find(row => row[0] === id); globalThis.taskLifecycleSession = { userId: id, displayName: u[1], username: `fixture-${id}`, roleLabel: u[2], isAdmin: Boolean(u[3]), clientId: null, employeeId: null, permissions: ['tasks'] }; };
  const call = body => app.POST(new Request('https://fixture.invalid/api/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  const successful = async body => { const r = await call(body); const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data; };
  const notices = async () => (await db.prepare('SELECT id,user_id,type,message,title,target_view,entity_id FROM system_notifications ORDER BY id').all()).results;
  let seen = 0, pushed = 0;
  const verify = async (type, recipients, target = 'tasks', message) => {
    const all = await notices(), fresh = all.slice(seen), deliveries = pushes.slice(pushed);
    assert.deepEqual(fresh.map(row => row.user_id).sort((a,b) => a-b), [...recipients].sort((a,b) => a-b));
    assert.ok(fresh.every(row => row.type === type && row.target_view === target));
    if (message) assert.ok(fresh.every(row => row.message.includes(message)));
    assert.deepEqual(deliveries.map(item => item.userId).sort((a,b) => a-b), [...recipients].sort((a,b) => a-b));
    for (const delivery of deliveries) {
      const row = fresh.find(item => item.id === delivery.data.id);
      assert.ok(row); assert.equal(row.user_id, delivery.userId);
      assert.equal(new URL(delivery.data.url, 'https://fixture.invalid').searchParams.get('view'), target);
    }
    seen = all.length; pushed = pushes.length;
    return fresh;
  };
  const data = { title: 'Lifecycle task', details: 'Design and video fixture', startAt: '2026-12-01T11:00', deadlineAt: '2026-12-31T20:00', assignedUserId: 2, additionalUserIds: [4, 2], assignments: [{ userId: 2, part: 'Design' }, { userId: 4, part: 'Video' }] };
  session(1);
  const created = await successful({ action: 'create', data }), id = created.tasks[0].id;
  const assignmentNotices = await verify('task_assigned', [2, 3, 4, 5]);
  const observerNotice = assignmentNotices.find(notice => notice.user_id === 3);
  assert.match(observerNotice.message, /Designer/);
  assert.match(observerNotice.message, /Editor/);
  assert.doesNotMatch(observerNotice.message, /to you/);
  const originalAssignment = await db.prepare('SELECT assigned_user_id,assigned_users_json,created_by_user_id,creator_approval,admin_approval FROM agency_tasks WHERE id=?').bind(id).first();
  assert.equal(originalAssignment.assigned_user_id, 2);
  assert.deepEqual(JSON.parse(originalAssignment.assigned_users_json).map(person => person.id), [2, 4]);
  assert.equal(originalAssignment.created_by_user_id, 1);
  assert.equal(originalAssignment.creator_approval, '');
  assert.equal(originalAssignment.admin_approval, '');
  session(2); await successful({ action: 'submit', id, submissionMethod: 'flash_drive', submissionPart: 'Design' });
  assert.equal((await verify('task_submitted', [1]))[0].title, 'Task part submitted');
  assert.equal((await call({ action: 'submit', id, submissionMethod: 'flash_drive' })).status, 409);
  await verify(null, []);
  session(4); await successful({ action: 'submit', id, submissionMethod: 'link', submissionUrl: 'https://example.test/video', submissionPart: 'Video' });
  assert.equal((await verify('task_submitted', [1]))[0].title, 'Task awaiting Account Manager review');
  session(3); assert.equal((await call({ action: 'approve', id, role: 'admin' })).status, 409); await verify(null, []);
  session(1); await successful({ action: 'reject', id, userId: 2, note: 'Use the revised brand colours' });
  await verify('task_revision_requested', [2], 'tasks', 'Use the revised brand colours');
  session(2); await successful({ action: 'submit', id, submissionMethod: 'other', submissionNotes: 'Delivered on office drive' });
  await verify('task_submitted', [1]);
  session(1); await successful({ action: 'approve', id, role: 'creator' }); await verify('task_reviewed', [2, 3, 4, 5]);
  session(3); await successful({ action: 'approve', id, role: 'admin' }); await verify('task_completed', [1, 2, 4, 5]);
  assert.equal((await call({ action: 'approve', id, role: 'admin' })).status, 409); await verify(null, []);

  // Admin edits notify the original sender, and removed workers learn their assignment has changed.
  await successful({ action: 'update', id, data: { ...data, assignedUserId: 4, additionalUserIds: [6] } });
  const changed = (await notices()).slice(seen), changedPushes = pushes.slice(pushed);
  assert.deepEqual(changed.filter(n => n.type === 'task_updated').map(n => n.user_id).sort((a,b) => a-b), [1,4,6]);
  assert.deepEqual(changed.filter(n => n.type === 'task_unassigned').map(n => n.user_id), [2]);
  assert.deepEqual(changedPushes.map(p => p.userId).sort((a,b) => a-b), [1,2,4,6]);
  seen += changed.length; pushed += changedPushes.length;
  assert.equal((await call({ action: 'update', id, data: { ...data, assignedUserId: 999 } })).status, 400); await verify(null, []);

  // Monthly tasks share this same delivery and review route and retain their destination.
  await db.prepare("UPDATE agency_tasks SET plan_slot='1/2026/12/1' WHERE id=?").bind(id).run();
  session(6); await successful({ action: 'submit', id, submissionMethod: 'flash_drive' }); await verify('task_submitted', [1], 'standard-tasks');
  session(1); await successful({ action: 'reject', id, userId: 6, note: 'Monthly plan revision' }); await verify('task_revision_requested', [6], 'standard-tasks', 'Monthly plan revision');
  session(6); await successful({ action: 'submit', id, submissionMethod: 'flash_drive' }); await verify('task_submitted', [1], 'standard-tasks');
  session(1); await successful({ action: 'approve', id, role: 'creator' }); await verify('task_reviewed', [3,4,5,6], 'standard-tasks');
  session(3); await successful({ action: 'approve', id, role: 'admin' }); await verify('task_completed', [1,4,5,6], 'standard-tasks');

  // An admin-created task still notifies its sender and needs two ordered reviews.
  session(3); const adminTask = await successful({ action: 'create', data: { ...data, title: 'Admin owned task', additionalUserIds: [] } });
  const adminId = adminTask.tasks.find(task => task.title === 'Admin owned task').id;
  await verify('task_assigned', [2, 5]);
  session(2); await successful({ action: 'submit', id: adminId, submissionMethod: 'flash_drive' }); await verify('task_submitted', [3]);
  session(3); assert.equal((await call({ action: 'approve', id: adminId, role: 'admin' })).status, 409); await verify(null, []);
  await successful({ action: 'approve', id: adminId, role: 'creator' }); await verify('task_reviewed', [2,5]);
  await successful({ action: 'approve', id: adminId, role: 'admin' }); await verify('task_completed', [2,5]);

  // An admin who is also assigned receives one notice; the creating admin gets no self-notification.
  await successful({ action: 'create', data: { ...data, title: 'Admin assignee deduplication', assignedUserId: 5, additionalUserIds: [2, 5] } });
  await verify('task_assigned', [2, 5]);
  assert.ok((await notices()).every(notice => ![7, 8].includes(notice.user_id)), 'Inactive and client-linked admins never receive internal task notices');
});
