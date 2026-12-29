import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';

test('document save responses identify their exact record during overlapping editor saves', async t => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work', { recursive: true });
  globalThis.documentIdentityNotices = [];
  globalThis.documentIdentityBarrier = null;
  const admin = { userId: 911, username: 'identity-admin', displayName: 'Identity Admin', roleLabel: 'Administrator', isAdmin: true, permissions: [], clientId: null, employeeId: null };
  const author = { ...admin, userId: 912, username: 'identity-author', displayName: 'Identity Author', isAdmin: false, roleLabel: 'Account Manager', permissions: ['quotations'] };
  globalThis.documentIdentitySessions = { admin, author, preview: { ...admin, preview: true }, denied: { ...author, permissions: [] } };
  await build({
    stdin: { contents: "export {GET as state, POST as save} from './app/api/state/route'; export {database} from './app/lib/database';", resolveDir: process.cwd() },
    outfile: 'work/document-save-identity-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{ name: 'isolated-document-identity', setup(builder) {
      builder.onResolve({ filter: /auth-server$/ }, () => ({ path: 'auth', namespace: 'identity-fixture' }));
      builder.onResolve({ filter: /^@vercel\/blob$/ }, () => ({ path: 'blob', namespace: 'identity-fixture' }));
      builder.onResolve({ filter: /document-notices$/ }, () => ({ path: 'notices', namespace: 'identity-fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'identity-fixture' }, ({ path }) => ({ contents: path === 'auth'
        ? "export async function ensureAuthDatabase(){}; export async function getSession(request){return globalThis.documentIdentitySessions[request.headers.get('x-test-session')] ?? null}; export async function requireAuth(request){return await getSession(request) ? null : Response.json({error:'Authentication required'},{status:401})}; export async function requirePermission(){return null}; export async function requireAnyPermission(){return null};"
        : path === 'notices'
          ? "export async function notifyDocumentCreated(id){globalThis.documentIdentityNotices.push(id);const gate=globalThis.documentIdentityBarrier;if(gate){if(++gate.arrived===gate.expected)gate.release();await gate.promise;}}"
          : "export async function put(){return {url:'synthetic-identity-only'}}; export async function get(){return null}; export async function del(){};" }));
    } }],
  });
  const app = await import('../work/document-save-identity-test.mjs');
  const db = app.database;
  for (const file of (await readdir('drizzle')).filter(name => name.endsWith('.sql')).sort()) {
    for (const sql of (await readFile(`drizzle/${file}`, 'utf8')).split('--> statement-breakpoint').filter(value => value.trim())) await db.prepare(sql).run();
  }
  for (const user of [admin, author]) await db.prepare("INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,permissions_json) VALUES(?,?,?,?,'fixture','fixture',1,?,?)")
    .bind(user.userId, user.username, user.displayName, user.roleLabel, user.isAdmin ? 1 : 0, JSON.stringify(user.permissions)).run();
  const request = (body, session = 'admin') => new Request('https://fixture.test/api/state', { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-test-session': session }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const post = async (body, session = 'admin') => { const response = await app.save(request(body, session)); return { status: response.status, data: await response.json() }; };
  const ok = async (body, session = 'admin') => { const result = await post(body, session); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; };
  const get = async (session = 'admin') => { const response = await app.state(request(undefined, session)); assert.equal(response.status, 200); return response.json(); };
  const createdClient = await ok({ action: 'createClient', data: { name: 'Identity QA', companyName: 'Synthetic Identity Client' } });
  assert.equal(Object.hasOwn(createdClient, 'savedDocumentId'), false, 'Unrelated mutations retain their original response shape');
  const client = createdClient.clients.find(row => row.companyName === 'Synthetic Identity Client');
  const category = createdClient.categories.find(row => row.name === 'Agency Fees');
  assert.ok(client && category);
  const draft = (label, type = 'invoice', extra = {}) => ({ type, companyKey: 'fmg', clientId: client.id, categoryId: category.id, date: '2026-12-29', preparedBy: 'Identity QA', currency: 'EGP', project: label, items: [{ id: label, description: label, qty: 1, unitPrice: 1200 }], notesExclusions: label, pdfBase64: Buffer.from(`Synthetic PDF ${label}`).toString('base64'), ...extra });
  const exact = async (response, label, type) => {
    assert.ok(Number.isSafeInteger(response.savedDocumentId) && response.savedDocumentId > 0);
    const returned = response.documents.find(row => row.id === response.savedDocumentId);
    assert.ok(returned, 'Exact saved record remains within the permission-filtered response');
    assert.equal(returned.project, label);
    assert.equal(returned.type, type);
    const stored = await db.prepare('SELECT id,type,project,items_json FROM documents WHERE id=?').bind(response.savedDocumentId).first();
    assert.equal(stored.project, label);
    assert.equal(stored.type, type);
    assert.equal(JSON.parse(stored.items_json)[0].description, label);
    return returned;
  };

  const first = await ok({ action: 'saveDocument', data: draft('First invoice') });
  await exact(first, 'First invoice', 'invoice');
  const second = await ok({ action: 'saveDocument', data: draft('Second invoice') });
  await exact(second, 'Second invoice', 'invoice');
  const quotation = await ok({ action: 'saveDocument', data: draft('Admin quotation', 'quotation') });
  await exact(quotation, 'Admin quotation', 'quotation');
  assert.equal(new Set([first.savedDocumentId, second.savedDocumentId, quotation.savedDocumentId]).size, 3);

  await t.test('two overlapping creates return different exact IDs even when both responses include both records', async () => {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    globalThis.documentIdentityBarrier = { expected: 2, arrived: 0, promise, release };
    try {
      const [left, right] = await Promise.all([
        ok({ action: 'saveDocument', data: draft('Tab A invoice') }),
        ok({ action: 'saveDocument', data: draft('Tab B invoice') }),
      ]);
      assert.notEqual(left.savedDocumentId, right.savedDocumentId);
      for (const response of [left, right]) {
        assert.ok(response.documents.some(row => row.id === left.savedDocumentId));
        assert.ok(response.documents.some(row => row.id === right.savedDocumentId));
      }
      await exact(left, 'Tab A invoice', 'invoice');
      await exact(right, 'Tab B invoice', 'invoice');
      const countBefore = (await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count;
      const updated = await ok({ action: 'saveDocument', data: draft('Tab B edited', 'invoice', { id: right.savedDocumentId }) });
      assert.equal(updated.savedDocumentId, right.savedDocumentId);
      await exact(updated, 'Tab B edited', 'invoice');
      assert.equal((await db.prepare('SELECT project FROM documents WHERE id=?').bind(left.savedDocumentId).first()).project, 'Tab A invoice');
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM documents').first()).count, countBefore);
    } finally { globalThis.documentIdentityBarrier = null; release(); }
  });

  await t.test('updates preserve identity and GET/other mutations do not leak a stale saved ID', async () => {
    const updated = await ok({ action: 'saveDocument', data: draft('Updated quotation', 'quotation', { id: quotation.savedDocumentId }) });
    assert.equal(updated.savedDocumentId, quotation.savedDocumentId);
    await exact(updated, 'Updated quotation', 'quotation');
    assert.equal(Object.hasOwn(await get(), 'savedDocumentId'), false);
    const status = await ok({ action: 'setDocumentStatus', id: quotation.savedDocumentId, status: 'Sent' });
    assert.equal(Object.hasOwn(status, 'savedDocumentId'), false);
  });

  await t.test('own-quotation access stays filtered and rejected writes return no saved identity', async () => {
    const own = await ok({ action: 'saveDocument', data: draft('Author quotation', 'quotation') }, 'author');
    await exact(own, 'Author quotation', 'quotation');
    assert.ok(own.documents.every(row => row.type === 'quotation' && row.createdByUserId === author.userId));
    assert.ok(!own.documents.some(row => row.id === quotation.savedDocumentId));
    for (const [session, data] of [['author', draft('Denied invoice')], ['author', draft('Denied quotation edit', 'quotation', { id: quotation.savedDocumentId })], ['preview', draft('Preview blocked')], ['denied', draft('No access')], ['missing', draft('Signed out')]]) {
      const rejected = await post({ action: 'saveDocument', data }, session);
      assert.ok([401, 403].includes(rejected.status));
      assert.equal(Object.hasOwn(rejected.data, 'savedDocumentId'), false);
    }
    const invalid = await post({ action: 'saveDocument', data: draft('Missing', 'invoice', { id: 999999 }) });
    assert.equal(invalid.status, 404);
    assert.equal(Object.hasOwn(invalid.data, 'savedDocumentId'), false);
  });
});
