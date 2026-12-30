import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const originalFetch = globalThis.fetch;
const envKeys = ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'];
const priorEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const databaseClosers = [];
let fixtureNumber = 0;
before(async () => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  process.env.VAPID_PUBLIC_KEY = 'fixture-only'; process.env.VAPID_PRIVATE_KEY = 'fixture-only';
  await mkdir('work', { recursive: true });
  await build({ stdin: { contents: "export * from './app/lib/client-trial-notices';export {database,closeTrialFixtureDatabase} from './app/lib/database';", resolveDir: process.cwd() }, outfile: 'work/client-trial-notices-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins: [{ name: 'isolated-trial-notices', setup(builder) {
    builder.onLoad({ filter: /[\\/]app[\\/]lib[\\/]database\.ts$/ }, async ({ path }) => ({ contents: (await readFile(path, 'utf8')) + '\nexport function closeTrialFixtureDatabase(){client?.close();client=null;}\n', loader: 'ts' }));
    builder.onResolve({ filter: /client-ledger$/ }, () => ({ path: 'ledger', namespace: 'trial-fixture' }));
    builder.onResolve({ filter: /client-engagement-store$/ }, () => ({ path: 'engagement', namespace: 'trial-fixture' }));
    builder.onResolve({ filter: /^@block65\/webcrypto-web-push$/ }, () => ({ path: 'push', namespace: 'trial-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'trial-fixture' }, ({ path }) => ({ contents: path === 'ledger' ? 'export async function ensureClientLedger(){}' : path === 'engagement' ? 'export async function ensureClientEngagementDatabase(){}' : 'export async function buildPushPayload(input){return {method:"POST",body:input.data}}' }));
  } }] });
  await build({ stdin: { contents: "export {GET as task} from './app/api/cron/task-reminders/route';export {GET as monthly} from './app/api/cron/monthly-fees/route';", resolveDir: process.cwd() }, outfile: 'work/client-trial-notices-routes-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins: [{ name: 'isolated-trial-routes', setup(builder) {
    for (const [filter, name, method] of [[/client-trial-notices$/, 'trials', 'runClientTrialNotices'], [/task-reminders$/, 'tasks', 'runTaskReminders'], [/monthly-fee-scheduler$/, 'billing', 'runScheduledMonthlyFees']]) {
      builder.onResolve({ filter }, () => ({ path: `${name}:${method}`, namespace: 'trial-routes' }));
    }
    builder.onLoad({ filter: /.*/, namespace: 'trial-routes' }, ({ path }) => { const [name, method] = path.split(':'); return { contents: `export async function ${method}(){const f=globalThis.trialRouteFixture;f.calls.push('${name}');return f.${name}();}` }; });
  } }] });
});
after(() => {
  for (const close of databaseClosers) close();
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(priorEnv)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});

const now = new Date('2027-04-15T10:00:00Z');
async function fixture() {
  const app = await import(`../work/client-trial-notices-test.mjs?fixture=${++fixtureNumber}`), db = app.database;
  databaseClosers.push(app.closeTrialFixtureDatabase);
  await db.batch([
    db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,is_admin INTEGER,client_id INTEGER,role_label TEXT)'),
    db.prepare(`CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,company_name TEXT,created_at TEXT,client_type TEXT,
      lifecycle_status TEXT,start_date TEXT,post_trial_monthly_fee REAL,trial_enabled INTEGER,trial_revision INTEGER,trial_enabled_at TEXT)`),
    db.prepare('CREATE TABLE client_ledger_profiles(client_id INTEGER PRIMARY KEY,status TEXT,start_date TEXT)'),
    db.prepare("INSERT INTO auth_users VALUES(1,1,1,NULL,'Administrator')"),
  ]);
  await app.ensureClientTrialNotices();
  const calls = []; let status = 201, fetchHook = null;
  globalThis.fetch = async (url, options) => { calls.push({ url, payload: JSON.parse(options.body) }); return fetchHook ? fetchHook(url, options) : new Response('', { status }); };
  const client = async (id = 1, overrides = {}) => {
    const row = { name: `Client ${id}`, company_name: `Brand ${id}`, created_at: '2027-01-01 08:00:00', client_type: 'retainer', lifecycle_status: 'active', start_date: '2027-01-15', post_trial_monthly_fee: 45000.5, trial_enabled: 1, trial_revision: 1, trial_enabled_at: '2027-01-15T08:00:00.000Z', ...overrides };
    await db.prepare('INSERT INTO clients VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(id, ...Object.values(row)).run();
  };
  const subscribe = async (id = 1, suffix = String(id)) => db.prepare("INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) VALUES(?,?,'fixture','fixture')").bind(id, `https://push.invalid/${suffix}`).run();
  const rows = async table => (await db.prepare(`SELECT * FROM ${table}`).all()).results;
  return { app, db, calls, client, subscribe, rows, setStatus: value => { status = value; }, setHook: hook => { fetchHook = hook; } };
}

test('trial notice eligibility excludes legacy, project, inactive, future, and incomplete trial settings', async () => {
  const f = await fixture();
  await f.client();
  await f.client(2, { trial_enabled: 0, trial_enabled_at: '', start_date: '2026-01-01' });
  await f.client(3, { client_type: 'project' });
  await f.client(4, { lifecycle_status: 'inactive' });
  await f.client(5, { start_date: '2027-02-01' });
  await f.client(6, { post_trial_monthly_fee: null });
  await f.client(7, { trial_enabled_at: '2027-04-16T00:00:00Z' });
  await f.client(8, { start_date: 'invalid' });
  await f.client(9); await f.db.prepare("INSERT INTO client_ledger_profiles VALUES(9,'hold','2027-01-15')").run();
  const early = await f.app.runClientTrialNotices(new Date('2027-04-14T21:59:59Z'));
  assert.equal(early.created, 0); assert.equal((await f.rows('system_notifications')).length, 0);
  const due = await f.app.runClientTrialNotices(now);
  assert.equal(due.created, 1); assert.equal((await f.rows('system_notifications'))[0].entity_id, 1);
  assert.equal(f.calls.length, 0, 'No registered device is required to create the inbox notification');
});

test('admin and client financial members receive one persisted trial reminder under concurrent runs', async () => {
  const f = await fixture(); await f.client();
  await f.db.prepare(`INSERT INTO auth_users VALUES(2,1,1,NULL,'Sub Admin'),(3,0,1,NULL,'Administrator'),
    (4,1,0,NULL,'Account Manager'),(10,1,0,1,'Client Owner'),(11,1,0,1,'Client Finance'),
    (12,1,0,1,'Client Portal'),(13,1,0,1,'Client Marketing'),(14,1,0,2,'Client Owner'),(15,0,0,1,'Client Owner')`).run();
  for (const id of [1, 2, 10, 11, 12]) await f.subscribe(id);
  const results = await Promise.all([f.app.runClientTrialNotices(now), f.app.runClientTrialNotices(now)]);
  assert.equal(results.reduce((sum, r) => sum + r.created, 0), 5);
  assert.equal(results.reduce((sum, r) => sum + r.pushed, 0), 5);
  const bells = await f.rows('system_notifications');
  assert.deepEqual(bells.map(row => row.user_id).sort((a, b) => a - b), [1, 2, 10, 11, 12]);
  for (const bell of bells) {
    assert.equal(bell.type, 'client_trial_ended'); assert.equal(bell.entity_id, 1);
    assert.match(bell.message, /Brand 1.*3-month trial ended on 2027-04-15.*EGP 45,000\.50 from 2027-05-01/);
    assert.equal(bell.target_view, bell.user_id < 10 ? 'client-portal-admin' : 'dashboard');
  }
  assert.equal(f.calls.length, 5);
  await f.db.prepare('DELETE FROM system_notifications').run();
  assert.equal((await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000))).created, 0);
  assert.equal((await f.rows('system_notifications')).length, 0);
  assert.equal((await f.rows('client_trial_notice_receipts')).length, 5);
});

test('explicitly reviewed past trials notify once, while enrollment time and Cairo day remain respected', async () => {
  const f = await fixture();
  await f.client(1, { start_date: '2026-09-30', trial_enabled_at: now.toISOString(), trial_revision: 2 });
  const before = await f.app.runClientTrialNotices(new Date(now.getTime() - 1)); assert.equal(before.created, 0);
  const first = await f.app.runClientTrialNotices(now); assert.equal(first.created, 1);
  const message = (await f.rows('system_notifications'))[0].message;
  assert.match(message, /ended on 2026-12-30/); assert.match(message, /from 2027-01-01/);
  assert.equal((await f.app.runClientTrialNotices(new Date(now.getTime() + 1))).created, 0);
});

test('failed inbox persistence rolls back its receipt and recovers on the next pulse', async () => {
  const f = await fixture(); await f.client(); await f.subscribe();
  await f.db.prepare("CREATE TRIGGER reject_trial_notice BEFORE INSERT ON system_notifications BEGIN SELECT RAISE(ABORT,'fixture failure'); END").run();
  const failed = await f.app.runClientTrialNotices(now);
  assert.equal(failed.errors, 1); assert.equal(failed.pending, 1); assert.equal((await f.rows('client_trial_notice_receipts')).length, 0); assert.equal(f.calls.length, 0);
  await f.db.prepare('DROP TRIGGER reject_trial_notice').run();
  const recovered = await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000));
  assert.equal(recovered.created, 1); assert.equal(recovered.pushed, 1); assert.equal(recovered.pending, 0);
});

test('transient push failure retries the same bell with bounded backoff and never repeats an accepted device', async () => {
  const f = await fixture(); await f.client(); await f.subscribe(); f.setStatus(503);
  assert.equal((await f.app.runClientTrialNotices(now)).pending, 1);
  const bell = (await f.rows('system_notifications'))[0];
  await f.app.runClientTrialNotices(new Date(now.getTime() + 59_000)); assert.equal(f.calls.length, 1);
  f.setStatus(201); const retry = await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000));
  assert.equal(retry.pushed, 1); assert.equal(retry.created, 0); assert.equal(retry.pending, 0);
  assert.deepEqual(f.calls.map(call => call.payload.id), [bell.id, bell.id]);
  await f.app.runClientTrialNotices(new Date(now.getTime() + 3_600_000)); assert.equal(f.calls.length, 2);
  await f.client(2); f.setStatus(503);
  for (const offset of [0, 60_000, 360_000, 1_260_000]) await f.app.runClientTrialNotices(new Date(now.getTime() + 4_000_000 + offset));
  const exhausted = (await f.rows('client_trial_notice_receipts')).find(row => row.client_id === 2);
  assert.equal(exhausted.attempts, 4); assert.equal(exhausted.push_state, 'exhausted');
});

test('revisions cancel stale pushes and create the new message; lost membership and reused client IDs cannot receive stale deliveries', async () => {
  const f = await fixture(); await f.client(); await f.subscribe(); f.setStatus(503);
  await f.db.prepare("INSERT INTO auth_users VALUES(10,1,0,1,'Client Owner')").run(); await f.subscribe(10);
  await f.app.runClientTrialNotices(now); assert.equal(f.calls.length, 2);
  await f.db.prepare('UPDATE clients SET trial_revision=2,post_trial_monthly_fee=50000 WHERE id=1').run();
  f.setStatus(201);
  const revised = await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000));
  assert.equal(revised.skipped, 2); assert.equal(revised.created, 2); assert.equal(revised.pushed, 2);
  assert.ok((await f.rows('system_notifications')).filter(row => row.message.includes('50,000.00')).length === 2);
  await f.client(2); f.setStatus(503); await f.app.runClientTrialNotices(new Date(now.getTime() + 120_000));
  await f.db.prepare("UPDATE clients SET created_at='2027-04-15 11:00:00',trial_enabled=0 WHERE id=2").run();
  const reused = await f.app.runClientTrialNotices(new Date(now.getTime() + 180_000)); assert.equal(reused.skipped, 1);
  await f.db.prepare('UPDATE clients SET trial_revision=3 WHERE id=1').run();
  await f.app.runClientTrialNotices(new Date(now.getTime() + 240_000));
  await f.db.prepare("UPDATE auth_users SET role_label='Client Marketing' WHERE id=10").run();
  await f.db.prepare('UPDATE auth_users SET active=0 WHERE id=1').run();
  const calls = f.calls.length;
  const revoked = await f.app.runClientTrialNotices(new Date(now.getTime() + 300_000));
  assert.equal(revoked.skipped, 2); assert.equal(f.calls.length, calls); assert.equal(revoked.pending, 0);
});

test('live leases prevent duplicate delivery and expired leases recover without another bell', async () => {
  const f = await fixture(); await f.client(); await f.subscribe(); f.setStatus(503);
  await f.app.runClientTrialNotices(now);
  await f.db.prepare("UPDATE client_trial_notice_receipts SET lease_token='interrupted',lease_until=?,next_attempt_at=0").bind(now.getTime() + 90_000).run();
  await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000)); assert.equal(f.calls.length, 1);
  f.setStatus(201);
  const recovered = await f.app.runClientTrialNotices(new Date(now.getTime() + 90_000));
  assert.equal(recovered.pushed, 1); assert.equal(recovered.created, 0); assert.equal((await f.rows('system_notifications')).length, 1);
});

test('permission changes between queue selection and push claim block a stale delivery', async () => {
  const f = await fixture(); await f.client(); await f.subscribe();
  const prepare = f.db.prepare.bind(f.db);
  f.db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes('RETURNING attempts')) {
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => {
        const bound = bind(...args), first = bound.first.bind(bound);
        bound.first = async () => { await prepare('UPDATE auth_users SET active=0 WHERE id=1').run(); return first(); };
        return bound;
      };
    }
    return statement;
  };
  try {
    const raced = await f.app.runClientTrialNotices(now);
    assert.equal(raced.created, 1); assert.equal(raced.pushed, 0); assert.equal(f.calls.length, 0);
  } finally { f.db.prepare = prepare; }
  const cancelled = await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000));
  assert.equal(cancelled.skipped, 1); assert.equal(cancelled.pending, 0);
});

test('clearing a queued trial reminder cancels its retry without recreating the inbox entry', async () => {
  const f = await fixture(); await f.client(); await f.subscribe(); f.setStatus(503);
  await f.app.runClientTrialNotices(now); assert.equal(f.calls.length, 1);
  await f.db.prepare('DELETE FROM system_notifications').run();
  const cleared = await f.app.runClientTrialNotices(new Date(now.getTime() + 60_000));
  assert.equal(cleared.skipped, 1); assert.equal(cleared.created, 0); assert.equal(cleared.pending, 0);
  assert.equal(f.calls.length, 1); assert.equal((await f.rows('client_trial_notice_receipts')).length, 1);
});

test('trial cron integration checks credentials and isolates trial errors from tasks and billing', async () => {
  const routes = await import('../work/client-trial-notices-routes-test.mjs');
  const prior = { cron: process.env.CRON_SECRET, task: process.env.TASK_REMINDER_SECRET };
  const empty = { created: 0, pushed: 0, pending: 0, errors: 0, pushErrors: 0, exhausted: 0, skipped: 0 };
  const state = { calls: [], trials: async () => empty, tasks: async () => ({ sent: 7 }), billing: async () => ({ created: 2, errors: 0 }) };
  globalThis.trialRouteFixture = state; process.env.CRON_SECRET = 'fixture-cron'; process.env.TASK_REMINDER_SECRET = 'fixture-task';
  try {
    for (const method of ['monthly', 'task']) assert.equal((await routes[method](new Request('https://fixture.test/cron'))).status, 401);
    assert.deepEqual(state.calls, []);
    const monthly = await routes.monthly(new Request('https://fixture.test/cron', { headers: { authorization: 'Bearer fixture-cron' } }));
    assert.equal(monthly.status, 200); assert.deepEqual((await monthly.json()).clientTrials, empty);
    state.trials = async () => { throw new Error('isolated trial error'); };
    const tasks = await routes.task(new Request('https://fixture.test/cron', { headers: { authorization: 'Bearer fixture-task' } }));
    const taskResult = await tasks.json(); assert.equal(tasks.status, 200); assert.equal(taskResult.sent, 7); assert.equal(taskResult.monthlyInvoices.created, 2); assert.equal(taskResult.clientTrials.errors, 1);
    const failedFallback = await routes.monthly(new Request('https://fixture.test/cron', { headers: { authorization: 'Bearer fixture-cron' } }));
    const fallback = await failedFallback.json(); assert.equal(failedFallback.status, 500); assert.equal(fallback.monthlyInvoices.created, 2); assert.equal(fallback.clientTrials.errors, 1);
  } finally {
    if (prior.cron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prior.cron;
    if (prior.task === undefined) delete process.env.TASK_REMINDER_SECRET; else process.env.TASK_REMINDER_SECRET = prior.task;
    delete globalThis.trialRouteFixture;
  }
});
