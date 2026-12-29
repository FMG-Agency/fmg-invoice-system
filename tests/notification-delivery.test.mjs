import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';

// Real isolated inbox database, synthetic subscriptions, and a mocked push builder.
// Never load .env.local, create VAPID keys, or contact a device provider.
process.env.TURSO_DATABASE_URL = 'file::memory:';
delete process.env.TURSO_AUTH_TOKEN;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
let app;
const originalFetch = globalThis.fetch;
const originalError = console.error;
const logs = [];
const input = { type: 'task_assigned', title: 'Synthetic task', message: 'Fixture only', targetView: 'tasks', entityId: 81, actorUserId: 4 };

before(async () => {
  await mkdir('work/notification-delivery-test', { recursive: true });
  await build({
    stdin: { contents: `export * from './app/lib/notifications'; export { database, closeTestDatabase } from './app/lib/database';`, resolveDir: process.cwd() },
    outfile: 'work/notification-delivery-test/app.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{ name: 'isolated-push', setup(builder) {
      builder.onLoad({ filter: /[\\/]app[\\/]lib[\\/]database\.ts$/ }, async ({ path }) => ({ contents: `${await readFile(path, 'utf8')}\nexport function closeTestDatabase() { client?.close(); }`, loader: 'ts' }));
      builder.onResolve({ filter: /^@block65\/webcrypto-web-push$/ }, () => ({ path: 'push', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export async function buildPushPayload(input) { return { method: 'POST', body: input.data }; }` }));
    } }],
  });
  app = await import('../work/notification-delivery-test/app.mjs');
  await app.database.prepare('PRAGMA foreign_keys = ON').run();
  await app.database.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY, active INTEGER NOT NULL)').run();
  await app.database.prepare('INSERT INTO auth_users(id,active) VALUES(1,1),(2,0),(3,1),(4,1),(5,1)').run();
  await app.ensureNotificationsDatabase();
  console.error = (...args) => logs.push(args);
  globalThis.fetch = async () => { throw new Error('Unexpected network access in isolated notification test'); };
});

after(() => {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  app?.closeTestDatabase();
});

const inbox = async () => (await app.database.prepare('SELECT user_id, type, entity_id, target_view FROM system_notifications ORDER BY id').all()).results;

test('missing or inactive recipients cannot block active inboxes; duplicates and actor are excluded', async () => {
  await app.notifyUsers([999, 2, 4, 1, 1, 3, 0, -1, 1.5, NaN], input);
  assert.deepEqual(await inbox(), [1, 3].map(user_id => ({ user_id, type: 'task_assigned', entity_id: 81, target_view: 'tasks' })));
  assert.equal(logs.length, 0, 'Missing or inactive recipients are skipped without triggering a database failure');
});

test('an inbox write failure for one recipient does not suppress the next recipient', async () => {
  await app.database.prepare('DELETE FROM system_notifications').run();
  await app.database.prepare(`CREATE TRIGGER fixture_reject_recipient BEFORE INSERT ON system_notifications WHEN NEW.user_id = 3 BEGIN SELECT RAISE(FAIL, 'Synthetic recipient failure'); END`).run();
  try {
    await app.notifyUsers([3, 1, 5], { ...input, type: 'task_revision_requested', targetView: 'standard-tasks' });
    assert.deepEqual((await inbox()).map(row => row.user_id), [1, 5]);
    assert.ok((await inbox()).every(row => row.target_view === 'standard-tasks'));
    assert.deepEqual(logs.at(-1), ['Notification inbox save failed', { userId: 3 }]);
  } finally {
    await app.database.prepare('DROP TRIGGER fixture_reject_recipient').run();
  }
});

test('all inboxes are persisted before push begins and a failing device does not block other recipients', async () => {
  await app.database.prepare('DELETE FROM system_notifications').run();
  for (const userId of [1, 2, 3, 4, 5]) await app.database.prepare('INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) VALUES(?,?,?,?)')
    .bind(userId, `https://push.invalid/fixture-${userId}`, 'fixture-only', 'fixture-only').run();
  // Only the mocked builder sees these strings; no cryptographic operation uses them.
  process.env.VAPID_PUBLIC_KEY = 'synthetic-test-only';
  process.env.VAPID_PRIVATE_KEY = 'synthetic-test-only';
  const delivered = [];
  const inboxesAtPush = [];
  globalThis.fetch = async (endpoint, request) => {
    inboxesAtPush.push((await inbox()).map(row => row.user_id));
    delivered.push({ endpoint, body: JSON.parse(request.body) });
    if (endpoint.endsWith('-1')) throw new Error('Synthetic push transport failure');
    return new Response('', { status: 201 });
  };
  try {
    await app.notifyUsers([1, 2, 4, 3, 5], { ...input, type: 'task_submitted', targetView: 'standard-tasks' });
    assert.deepEqual((await inbox()).map(row => row.user_id), [1, 3, 5]);
    assert.deepEqual(delivered.map(row => row.endpoint).sort(), [1, 3, 5].map(id => `https://push.invalid/fixture-${id}`));
    assert.ok(inboxesAtPush.every(users => JSON.stringify(users) === JSON.stringify([1, 3, 5])));
    assert.ok(delivered.every(row => row.body.title === input.title && row.body.url.includes('view=standard-tasks')));
    assert.equal((await app.database.prepare('SELECT active FROM push_subscriptions WHERE user_id = 1').first()).active, 1, 'Transient failures retain subscriptions');
    assert.doesNotMatch(JSON.stringify(logs), /push\.invalid|synthetic-test-only|Fixture only/);
  } finally {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    globalThis.fetch = async () => { throw new Error('Unexpected network access in isolated notification test'); };
  }
});
