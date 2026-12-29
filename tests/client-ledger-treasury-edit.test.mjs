import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';

test('client statements edit Treasury sources atomically with real finance authorization', async t => {
  // This fixture never reads local environment files or connects to production services.
  const databaseFile = `work/client-ledger-label-${process.pid}-${crypto.randomUUID()}.sqlite`;
  process.env.TURSO_DATABASE_URL = 'file:' + databaseFile;
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  await mkdir('work', { recursive: true });
  await build({
    stdin: { contents: `
      export {POST as authenticate} from './app/api/auth/route';
      export {POST as accountView} from './app/api/account-view/route';
      export {GET as stateGET} from './app/api/state/route';
      export {GET as ledgerGET,POST as ledgerPOST} from './app/api/client-ledger/route';
      export {GET as contextGET} from './app/api/client-ledger/treasury-entry/route';
      export {GET as portalGET} from './app/api/client-portal/route';
      export {GET as treasuryGET,POST as treasuryPOST} from './app/api/treasury/route';
      export {clientStatementReport} from './app/lib/finance-reports';
      export {createFinancePdf,createFinanceWorkbook} from './app/lib/finance-export';
      export {database,closeTestDatabase} from './app/lib/database';`, resolveDir: process.cwd() },
    outfile: 'work/client-ledger-treasury-edit-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{ name: 'isolated-treasury-edit-services', setup(builder) {
      builder.onResolve({ filter: /^@vercel\/blob$/ }, () => ({ path: 'blob', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: "export async function put(){return {url:'fixture'}}export async function del(){}export async function get(){return null}" }));
      builder.onLoad({ filter: /[\\/]app[\\/]lib[\\/]database\.ts$/ }, async ({ path }) => ({ contents: await readFile(path,'utf8') + '\nexport function closeTestDatabase(){client?.close();client=null;}', loader: 'ts' }));
    }}],
  });
  const app = await import('../work/client-ledger-treasury-edit-test.mjs'), db = app.database;
  t.after(async () => {
    app.closeTestDatabase();
    await Promise.all(['','-wal','-shm'].map(suffix => rm(databaseFile + suffix,{force:true})));
  });
  for (const file of (await readdir('drizzle')).filter(file => file.endsWith('.sql')).sort()) {
    for (const sql of (await readFile('drizzle/' + file,'utf8')).split('--> statement-breakpoint').filter(sql => sql.trim())) await db.prepare(sql).run();
  }
  const request = (url, cookie = '', body, headers = {}) => new Request('https://fixture.test' + url, {
    method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = async promise => { const response = await promise; return { status: response.status, data: await response.json() }; };
  const success = async promise => { const response = await result(promise); assert.equal(response.status,200,JSON.stringify(response.data)); return response.data; };
  const password = 'IsolatedTreasuryEditFixture123';
  const setup = await app.authenticate(request('/api/auth','',{ action: 'setup', username: 'treasury-edit-admin', password }));
  assert.equal(setup.status,201);
  const adminCookie = setup.headers.get('set-cookie').split(';')[0];
  await success(app.stateGET(request('/api/state',adminCookie)));
  await db.prepare("INSERT INTO clients(id,name,company_name,owner_name,phone,email,address,notes,lifecycle_status) VALUES(1,'First brand','First brand','Owner','','','','','active'),(2,'Second brand','Second brand','Owner','','','','','active')").run();
  await db.prepare("INSERT INTO production_work_orders(id,client_id,client_name,bundle_catalog_id,bundle_name,work_date,created_by_user_id,created_by_name,created_by_role) VALUES(1,1,'First brand',1,'Fixture bundle','2026-12-01',1,'Admin','Administrator'),(2,2,'Second brand',1,'Fixture bundle','2026-12-01',1,'Admin','Administrator')").run();
  const template = await db.prepare('SELECT password_hash,password_salt,password_iterations FROM auth_users WHERE id=1').first();
  const fixtures = [[2,'edit-finance','Finance',null,['finance']],[3,'edit-staff','Team Member',null,['clients']],[4,'edit-owner','Client Owner',1,['client_portal']],[5,'edit-marketing','Client Marketing',1,['client_portal']]];
  const cookies = {};
  for (const [id,username,role,clientId,permissions] of fixtures) {
    await db.prepare('INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,active,permissions_json,client_id) VALUES(?,?,?,?,?,?,?,0,1,?,?)').bind(id,username,username,role,template.password_hash,template.password_salt,template.password_iterations,JSON.stringify(permissions),clientId).run();
    const response = await app.authenticate(request('/api/auth','',{ action: 'login', username, password, accountType: clientId === null ? 'team' : 'client' }));
    assert.equal(response.status,200);
    cookies[username] = response.headers.get('set-cookie').split(';')[0];
  }
  const treasury = (month = '2026-12') => success(app.treasuryGET(request('/api/treasury?month=' + month,adminCookie)));
  const ledger = (clientId = 1, year = 2026) => success(app.ledgerGET(request(`/api/client-ledger?year=${year}&currency=EGP&clientId=${clientId}`,adminCookie)));
  const post = (body,cookie = adminCookie,headers = {}) => app.treasuryPOST(request('/api/treasury',cookie,body,headers));
  const ledgerPost = body => app.ledgerPOST(request('/api/client-ledger?year=2026&currency=EGP&clientId=1',adminCookie,body));
  const context = (transactionId,clientId = 1,cookie = adminCookie,headers = {}) => app.contextGET(request(`/api/client-ledger/treasury-entry?transactionId=${transactionId}&clientId=${clientId}`,cookie,undefined,headers));
  const receiptRows = id => db.prepare('SELECT * FROM client_financial_transactions WHERE source_key=? ORDER BY id').bind('treasury-payment:' + id).all().then(value => value.results);
  const snapshot = async () => {
    const tables = ['treasury_entries','treasury_months','treasury_opening_balances','client_financial_transactions','client_ledger_descriptions'];
    const values = await Promise.all(tables.map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()));
    return Object.fromEntries(tables.map((table,index) => [table,values[index].results]));
  };
  const unchanged = async (promiseFactory,statuses) => {
    const before = await snapshot(), response = await result(promiseFactory());
    assert.ok(statuses.includes(response.status),JSON.stringify(response));
    assert.deepEqual(await snapshot(),before,'Rejected edits cannot partially change either ledger, labels, opening balances or month versions');
    return response;
  };
  const editBody = (ctx,changes = {},description = ctx.ledger.description) => ({
    ...ctx.entry, action: 'save', editing: true, month: ctx.state.month, version: ctx.state.version,
    postToClientAccount: Boolean(ctx.entry.postToClientAccount), ...changes,
    ledgerSource: { ...ctx.ledger, description },
  });
  let state = await treasury();
  const income = state.categories.find(row => row.kind === 'income'), expense = state.categories.find(row => row.kind === 'expense');
  const incomeSub = state.subcategories.find(row => row.categoryId === income.id), expenseSub = state.subcategories.find(row => row.categoryId === expense.id);
  const insta = state.methods.find(row => row.name === 'InstaPay'), cash = state.methods.find(row => row.name === 'نقدي');
  assert.ok(insta && cash);
  state = await success(post({ action: 'opening', month: '2026-12', version: state.version, amountCents: 100000, balances: [{ methodId: insta.id, amountCents: 100000 }] }));
  await ledger();
  const create = async (changes = {}) => {
    const current = await treasury();
    const entry = { action: 'save', id: crypto.randomUUID(), editing: false, month: current.month, version: current.version, date: '2026-12-10', kind: 'income', categoryId: income.id, subcategoryId: incomeSub.id, methodId: insta.id, amountCents: 10000, description: 'Original client receipt', party: 'Original payer', reference: 'EDIT-1', clientId: 1, workOrderId: null, postToClientAccount: true, ...changes };
    await success(post(entry));
    return { entry, transaction: (await receiptRows(entry.id))[0] };
  };
  const primary = await create(), transactionId = primary.transaction.id;
  const unrelated = await create({ clientId: 2, amountCents: 5000, description: 'Unrelated receipt' });
  const unrelatedBefore = { entry: await db.prepare('SELECT * FROM treasury_entries WHERE id=?').bind(unrelated.entry.id).first(), receipt: await receiptRows(unrelated.entry.id) };

  await t.test('context is internal Finance only and private source metadata never reaches client portal', async () => {
    for (const cookie of [adminCookie,cookies['edit-finance']]) {
      const ctx = await success(context(transactionId,1,cookie));
      assert.equal(ctx.entry.id,primary.entry.id);
      assert.equal(ctx.state.month,'2026-12');
      assert.equal(ctx.ledger.transactionId,transactionId);
      assert.equal(ctx.ledger.clientId,1);
      assert.equal(ctx.ledger.description,null);
      assert.equal(ctx.ledger.category,null);
      assert.equal(ctx.ledger.defaultCategory,'');
      assert.equal(typeof ctx.ledger.descriptionVersion,'string');
    }
    const line = (await ledger()).entries.find(row => row.id === transactionId && row.source === 'transaction');
    assert.equal(line.treasuryEntryId,primary.entry.id);
    assert.equal(line.treasuryMonth,'2026-12');
    const portal = await success(app.portalGET(request('/api/client-portal?clientId=1&year=2026',cookies['edit-owner'])));
    const publicLine = portal.financials.accounts.find(row => row.currency === 'EGP').entries.find(row => row.key === line.key);
    assert.ok(publicLine);
    assert.equal(Object.hasOwn(publicLine,'treasuryEntryId'),false);
    assert.equal(Object.hasOwn(publicLine,'treasuryMonth'),false);
    const preview = await app.accountView(request('/api/account-view',adminCookie,{ userId: 2 }));
    assert.equal(preview.status,200);
    const previewCookie = adminCookie + '; ' + preview.headers.get('set-cookie').split(';')[0];
    const ctx = await success(context(transactionId));
    for (const cookie of [cookies['edit-staff'],cookies['edit-owner'],cookies['edit-marketing'],previewCookie]) {
      await unchanged(() => context(transactionId,1,cookie),[401,403]);
      await unchanged(() => post(editBody(ctx,{ amountCents: 99999 }),cookie),[401,403]);
    }
    await unchanged(() => context(transactionId,1,''),[401]);
    await unchanged(() => post(editBody(ctx),''),[401]);
    await unchanged(() => context(transactionId,1,adminCookie,{ origin: 'https://other.invalid' }),[403]);
    await unchanged(() => post(editBody(ctx),adminCookie,{ origin: 'https://other.invalid' }),[403]);
  });

  await t.test('full finance edits and positive/negative flips preserve one receipt and correct balances', async () => {
    let ctx = await success(context(transactionId));
    const changed=editBody(ctx,{ date: '2026-12-11', amountCents: -12345, methodId: cash.id, description: 'Refund source description', party: 'Updated payer', reference: 'EDIT-2', workOrderId: 1 },'Client statement custom label');
    changed.ledgerSource.category='  Client refunds  ';
    await success(post(changed,cookies['edit-finance']));
    ctx = await success(context(transactionId));
    assert.equal(ctx.entry.amountCents,-12345);
    assert.equal(ctx.entry.date,'2026-12-11');
    assert.equal(ctx.entry.methodId,cash.id);
    assert.equal(ctx.entry.party,'Updated payer');
    assert.equal(ctx.entry.workOrderId,1);
    assert.equal(ctx.ledger.description,'Client statement custom label');
    assert.equal(ctx.ledger.category,'Client refunds');
    assert.equal(ctx.ledger.defaultCategory,'تسوية');
    let rows = await receiptRows(primary.entry.id);
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,transactionId);
    assert.equal(rows[0].type,'refund');
    assert.equal(rows[0].amount,123.45);
    assert.equal(rows[0].transaction_date,'2026-12-11');
    assert.equal(rows[0].payment_method,cash.name);
    assert.equal(rows[0].reference,'EDIT-2');
    assert.equal(rows[0].notes,'Refund source description');
    let account = await ledger(), line = account.entries.find(row => row.key === 'transaction:' + transactionId);
    assert.equal(line.creditCents,-12345);
    assert.equal(line.debitCents,0);
    assert.equal(line.description,'Client statement custom label');
    assert.equal(line.category,'Client refunds');assert.equal(line.categoryOverride,true);assert.equal(line.defaultCategory,'تسوية');
    assert.equal(ctx.entry.categoryId,income.id);assert.equal(ctx.entry.subcategoryId,incomeSub.id);
    assert.equal(account.accounts.find(row => row.clientId === 1).balanceCents,12345);
    state = await treasury();
    assert.equal(state.closingCents,92655);
    assert.equal(state.balances.find(row => row.methodId === insta.id).closingCents,105000);
    assert.equal(state.balances.find(row => row.methodId === cash.id).closingCents,-12345);
    const legacyEdit=editBody(ctx,{ amountCents: 23456, methodId: insta.id, description: 'Positive receipt again' },null);
    delete legacyEdit.ledgerSource.category;
    await success(post(legacyEdit));
    rows = await receiptRows(primary.entry.id);
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,transactionId);
    assert.equal(rows[0].type,'payment');
    account = await ledger(); line = account.entries.find(row => row.key === 'transaction:' + transactionId);
    assert.equal(line.description,'Positive receipt again');
    assert.equal(line.descriptionOverride,false);
    assert.equal(line.category,'Client refunds','A legacy full-source save omitting classification preserves its display override');
    assert.equal(line.defaultCategory,'');assert.equal(line.categoryOverride,true);
    assert.equal(line.creditCents,23456);
    assert.equal(account.accounts.find(row => row.clientId === 1).balanceCents,-23456);
    assert.equal((await treasury()).closingCents,128456);
  });

  await t.test('full-source modal resets classification independently and rejects stale or invalid display edits', async () => {
    let ctx=await success(context(transactionId));
    const before=await snapshot();
    const monetary=(await ledger()).entries.map(({key,debitCents,creditCents,balanceCents})=>({key,debitCents,creditCents,balanceCents}));
    let payload=editBody(ctx,{},'Treasury name retained while category resets');payload.ledgerSource.category=null;
    await success(post(payload));
    let line=(await ledger()).entries.find(row=>row.key==='transaction:'+transactionId);
    assert.equal(line.category,'');assert.equal(line.categoryOverride,false);assert.equal(line.description,payload.ledgerSource.description);
    const source=await db.prepare('SELECT kind,category_id,subcategory_id,amount_cents,income_sign FROM treasury_entries WHERE id=?').bind(primary.entry.id).first();
    assert.deepEqual(source,{kind:'income',category_id:income.id,subcategory_id:incomeSub.id,amount_cents:23456,income_sign:1});
    ctx=await success(context(transactionId));
    payload=editBody(ctx,{},null);payload.ledgerSource.category='Campaign receipts';
    await success(post(payload));
    line=(await ledger()).entries.find(row=>row.key==='transaction:'+transactionId);
    assert.equal(line.description,'Positive receipt again');assert.equal(line.descriptionOverride,false);assert.equal(line.category,'Campaign receipts');assert.equal(line.sourceLabel,'Treasury receipt');
    assert.deepEqual((await ledger()).entries.map(({key,debitCents,creditCents,balanceCents})=>({key,debitCents,creditCents,balanceCents})),monetary);
    assert.equal((await treasury()).closingCents,128456);
    assert.deepEqual((await snapshot()).treasury_opening_balances,before.treasury_opening_balances);
    const fresh=await success(context(transactionId));
    for(const category of ['', '   ', 'x'.repeat(201)])await unchanged(()=>post({...editBody(fresh),ledgerSource:{...fresh.ledger,category}}),[400]);
    await unchanged(()=>post({...editBody(ctx,{amountCents:99999}),version:fresh.state.version,ledgerSource:{...ctx.ledger,category:'Stale category'}}),[409]);
  });

  await t.test('invalid sources and stale month or label snapshots reject without partial edits', async () => {
    const ctx = await success(context(transactionId));
    await unchanged(() => context(transactionId,2),[400,404,409]);
    await unchanged(() => context(999999,1),[404]);
    const manual = await db.prepare("INSERT INTO client_financial_transactions(client_id,type,amount,currency,transaction_date,source_key) VALUES(2,'payment',1,'EGP','2025-01-01','manual-fixture-context') RETURNING id").first();
    await unchanged(() => context(manual.id,2),[400,404,409]);
    for (const patch of [
      { id: unrelated.entry.id }, { editing: false }, { version: ctx.state.version - 1 },
      { workOrderId: 2 }, { subcategoryId: expenseSub.id },
      { ledgerSource: { ...ctx.ledger, clientId: 2 } },
      { ledgerSource: { ...ctx.ledger, transactionId: unrelated.transaction.id } },
      { ledgerSource: { ...ctx.ledger, descriptionVersion: 'stale-token' } },
    ]) await unchanged(() => post({ ...editBody(ctx,{ amountCents: 99999 }), ...patch }),[400,403,404,409]);
    const line = (await ledger()).entries.find(row => row.key === 'transaction:' + transactionId);
    await success(ledgerPost({ action: 'saveEntryDescription', source: 'transaction', id: transactionId, clientId: 1, version: line.descriptionVersion, description: 'Concurrent label' }));
    await unchanged(() => post(editBody(ctx,{ amountCents: 99999 },null)),[409]);
    const current = await success(context(transactionId));
    await success(post(editBody(current,{},null)));
    const currentVersion = (await treasury()).version;
    await unchanged(() => post({ ...editBody(current,{},'Cannot resurrect old override'), version: currentVersion }),[409]);
    const latestLine = (await ledger()).entries.find(row => row.key === 'transaction:' + transactionId);
    await unchanged(() => ledgerPost({ action: 'saveTransaction', id: transactionId, version: latestLine.version, requestId: crypto.randomUUID(), clientId: 1, documentId: null, type: 'payment', amountCents: 1, currency: 'EGP', date: '2026-12-11', description: 'Bypass source' }),[403]);
  });

  await t.test('duplicate simultaneous submits create exactly one financial revision and one projection', async () => {
    const ctx = await success(context(transactionId));
    const body = editBody(ctx,{},'Winning concurrent save');body.ledgerSource.category='Winning concurrent classification';
    const responses = await Promise.all([result(post(body)),result(post(body))]);
    assert.deepEqual(responses.map(row => row.status).sort(),[200,409]);
    const after = await success(context(transactionId));
    assert.equal(after.state.version,ctx.state.version + 1);
    assert.equal(after.entry.amountCents,ctx.entry.amountCents);
    assert.equal(after.ledger.description,'Winning concurrent save');
    assert.equal(after.ledger.category,'Winning concurrent classification');
    const rows = await receiptRows(primary.entry.id);
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,transactionId);
  });

  await t.test('cross-month edits require both openings and fresh versions and move one source atomically', async () => {
    let ctx = await success(context(transactionId));
    await unchanged(() => post(editBody(ctx,{ date: '2027-01-05', destinationVersion: 0 })),[400,409]);
    let january = await treasury('2027-01');
    january = await success(post({ action: 'opening', month: january.month, version: january.version, amountCents: 200000, balances: [{ methodId: cash.id, amountCents: 200000 }] }));
    ctx = await success(context(transactionId));
    await unchanged(() => post(editBody(ctx,{ date: '2027-01-05' })),[400,409]);
    await unchanged(() => post(editBody(ctx,{ date: '2027-01-05', destinationVersion: january.version - 1 })),[409]);
    const sourceVersion = ctx.state.version, targetVersion = january.version;
    const movedPayload=editBody(ctx,{ date: '2027-01-05', destinationVersion: targetVersion, amountCents: 30000, methodId: cash.id, clientId: 2, workOrderId: 2, description: 'Reassigned January receipt' },null);
    movedPayload.ledgerSource.category=null;
    await success(post(movedPayload));
    const december = await treasury(); january = await treasury('2027-01');
    assert.equal(december.version,sourceVersion + 1);
    assert.equal(january.version,targetVersion + 1);
    assert.equal(december.entries.some(row => row.id === primary.entry.id),false);
    assert.equal(january.entries.filter(row => row.id === primary.entry.id).length,1);
    assert.equal(december.closingCents,105000);
    assert.equal(january.closingCents,230000);
    assert.equal(january.balances.find(row => row.methodId === cash.id).closingCents,230000);
    const rows = await receiptRows(primary.entry.id);
    assert.equal(rows.length,1); assert.equal(rows[0].id,transactionId);
    assert.equal(rows[0].client_id,2); assert.equal(rows[0].transaction_date,'2027-01-05');
    assert.equal((await ledger()).entries.some(row => row.id === transactionId),false);
    const moved = (await ledger(2,2027)).entries.find(row => row.key === 'transaction:' + transactionId);
    assert.equal(moved.creditCents,30000); assert.equal(moved.description,'Reassigned January receipt');
    assert.equal(moved.descriptionOverride,false); assert.equal(moved.treasuryMonth,'2027-01');
    assert.equal(moved.category,'');assert.equal(moved.categoryOverride,false,'Explicitly resetting classification on reassignment prevents old-client labels carrying over');
    await unchanged(() => context(transactionId,1),[400,404,409]);
    await unchanged(() => post(editBody(ctx,{ amountCents: 88888 })),[400,404,409]);
  });

  await t.test('a label changed after validation prevents the financial write inside the transaction', async () => {
    const ctx = await success(context(transactionId,2));
    const current = (await ledger(2,2027)).entries.find(row => row.key === 'transaction:' + transactionId);
    const originalBatch = db.batch;
    let intercepted = false, expected;
    db.batch = async statements => {
      if (!intercepted && statements.some(statement => /UPDATE treasury_entries SET/i.test(statement.sql))) {
        intercepted = true;
        await success(ledgerPost({ action: 'saveEntryDescription', source: 'transaction', id: transactionId, clientId: 2, version: current.descriptionVersion, description: 'Concurrent winning label',category:'Concurrent winning category' }));
        expected = await snapshot();
      }
      return originalBatch.call(db,statements);
    };
    try {
      const response = await result(post(editBody(ctx,{ amountCents: -98765 },'Losing stale label')));
      assert.ok(intercepted,'The competing edit must run after validation and before the financial batch');
      assert.equal(response.status,409,JSON.stringify(response.data));
      assert.deepEqual(await snapshot(),expected,'Only the competing label edit may persist');
    } finally { db.batch = originalBatch; }
  });

  await t.test('downstream failures roll back source, projection, custom label and month versions together', async () => {
    const ctx = await success(context(transactionId,2));
    const destination = await treasury();
    await db.prepare("CREATE TRIGGER reject_statement_source_edit BEFORE UPDATE ON client_financial_transactions WHEN NEW.reference='REJECT-FIXTURE' BEGIN SELECT RAISE(ABORT,'fixture downstream failure'); END").run();
    const originalError = console.error;
    try {
      console.error = () => {};
      await unchanged(() => post(editBody(ctx,{ date: '2026-12-15', destinationVersion: destination.version, amountCents: -9000, reference: 'REJECT-FIXTURE' },'Must roll back this label')),[500]);
    } finally { console.error = originalError; await db.prepare('DROP TRIGGER reject_statement_source_edit').run(); }
  });

  await t.test('unlinking, expense conversion and deleted-source attempts affect only their linked movement', async () => {
    const unlink = await create(), unlinkContext = await success(context(unlink.transaction.id));
    await success(post(editBody(unlinkContext,{ postToClientAccount: false })));
    assert.deepEqual(await receiptRows(unlink.entry.id),[]);
    assert.ok(await db.prepare('SELECT id FROM treasury_entries WHERE id=?').bind(unlink.entry.id).first());
    await unchanged(() => post(editBody(unlinkContext,{ amountCents: 77777 })),[400,404,409]);
    const convert = await create(), convertContext = await success(context(convert.transaction.id));
    const before = await treasury();
    await success(post(editBody(convertContext,{ kind: 'expense', categoryId: expense.id, subcategoryId: expenseSub.id, amountCents: -2000 },null)));
    assert.deepEqual(await receiptRows(convert.entry.id),[]);
    const after = await treasury();
    assert.equal(after.closingCents,before.closingCents - 10000 + 2000);
    assert.equal(after.entries.find(row => row.id === convert.entry.id).amountCents,-2000);
    const deleted = await create(), deletedContext = await success(context(deleted.transaction.id));
    await success(post({ action: 'delete', month: deletedContext.state.month, version: deletedContext.state.version, id: deleted.entry.id }));
    await unchanged(() => context(deleted.transaction.id),[404]);
    await unchanged(() => post(editBody(deletedContext)),[400,404,409]);
    assert.deepEqual(await receiptRows(unrelated.entry.id),unrelatedBefore.receipt);
    assert.deepEqual(await db.prepare('SELECT * FROM treasury_entries WHERE id=?').bind(unrelated.entry.id).first(),unrelatedBefore.entry);
  });

  await t.test('legacy full-source edits preserve the chosen display category even when assigning a new client',async()=>{
    const fixture=await create();let ctx=await success(context(fixture.transaction.id));
    const classified=editBody(ctx);classified.ledgerSource.category='Selected receipt group';
    await success(post(classified));ctx=await success(context(fixture.transaction.id));
    const moved=editBody(ctx,{clientId:2,description:'Explicitly moved receipt'},null);
    delete moved.ledgerSource.category;
    await success(post(moved));
    assert.equal((await ledger()).entries.some(row=>row.key==='transaction:'+fixture.transaction.id),false);
    const line=(await ledger(2)).entries.find(row=>row.key==='transaction:'+fixture.transaction.id);
    assert.equal(line.category,'Selected receipt group');assert.equal(line.categoryOverride,true);
    assert.equal(line.sourceLabel,'Treasury receipt');assert.equal(line.creditCents,10000);
    assert.equal((await success(context(fixture.transaction.id,2))).entry.categoryId,income.id);
    assert.equal((await receiptRows(fixture.entry.id)).length,1);
  });

  await t.test('saved names and categories survive a database reopen and reach actual branded PDF and XLSX exports without changing money',async()=>{
    await db.prepare("INSERT INTO clients(id,name,company_name,owner_name,phone,email,address,notes,lifecycle_status) VALUES(3,'Verification brand','Verification brand','Owner','','','','','active')").run();
    const mg=await db.prepare("SELECT id FROM categories WHERE prefix='MG' LIMIT 1").first();
    assert.ok(mg);
    const oldLabels=['OLD INVOICE NAME','OLD POSITIVE RECEIPT','OLD NEGATIVE RECEIPT'];
    await db.prepare(`INSERT INTO documents(id,type,company_key,generated_code,client_id,category_id,date,valid_until,prepared_by,currency,project,status,items_json,subtotal,discount,tax,total,payment_terms,notes_exclusions,pdf_key,created_by_user_id,created_by_name)
      VALUES(9001,'invoice','fmg','Verify-MG9001',3,?,'2026-12-02','','Finance','EGP','Old invoice heading','Sent',?,543.21,0,0,543.21,'','','',1,'Fixture author')`).bind(mg.id,JSON.stringify([{id:'verify-bundle',kind:'package',description:oldLabels[0],qty:1,unitPrice:543.21}])).run();
    const positive=await create({clientId:3,date:'2026-12-04',amountCents:12345,description:oldLabels[1],reference:'VERIFY-POS'});
    const negative=await create({clientId:3,date:'2026-12-05',amountCents:-2345,description:oldLabels[2],reference:'VERIFY-NEG',methodId:cash.id});
    const labels=[
      {key:'invoice:9001',name:'تصوير منتجات ديسمبر\nUpdated invoice\nجلسة التصوير الرئيسية',category:'جلسات تصوير · Shoot fees'},
      {key:'transaction:'+positive.transaction.id,name:'دفعة تصوير ديسمبر · Updated receipt',category:'دفعات العملاء · Client payments'},
      {key:'transaction:'+negative.transaction.id,name:'تصحيح دفعة العميل · Updated reversal',category:'تسويات الإيراد · Income corrections'},
    ];
    const financialSources=async()=>({
      documents:(await db.prepare('SELECT * FROM documents ORDER BY id').all()).results,
      treasury:(await db.prepare('SELECT id,month,date,kind,category_id,subcategory_id,method_id,amount_cents,income_sign,expense_sign,description,party,reference,client_id,work_order_id,ledger_linked FROM treasury_entries ORDER BY id').all()).results,
      transactions:(await db.prepare('SELECT id,client_id,document_id,type,amount,ledger_sign,currency,transaction_date,payment_method,reference,notes,source_key,ledger_description,ledger_category FROM client_financial_transactions ORDER BY id').all()).results,
    });
    const moneyView=s=>({accounts:s.accounts,entries:s.entries.map(({key,date,debitCents,creditCents,balanceCents})=>({key,date,debitCents,creditCents,balanceCents})),totals:s.totals});
    const cashView=s=>({openingCents:s.openingCents,incomeCents:s.incomeCents,expenseCents:s.expenseCents,closingCents:s.closingCents,balances:s.balances,entries:s.entries.map(({id,amountCents,balanceCents})=>({id,amountCents,balanceCents}))});
    const beforeState=await ledger(3),beforeSources=await financialSources(),beforeMoney=moneyView(beforeState);
    const beforeCash=cashView(await treasury()),beforeOther=await ledger(2);
    assert.equal(beforeState.accounts.find(row=>row.clientId===3).balanceCents,44321);
    const invoice=beforeState.entries.find(row=>row.key===labels[0].key);
    await success(ledgerPost({action:'saveEntryDescription',source:'invoice',id:invoice.id,clientId:3,version:invoice.descriptionVersion,description:labels[0].name,category:labels[0].category}));
    for(const [fixture,label] of [[positive,labels[1]],[negative,labels[2]]]) {
      const ctx=await success(context(fixture.transaction.id,3));
      const payload=editBody(ctx,{},label.name);payload.ledgerSource.category=label.category;
      await success(post(payload,cookies['edit-finance']));
    }
    // A browser refresh is a new request; reopening the file connection also rules out process-local-only state.
    const refreshed=await ledger(3);
    assert.deepEqual(moneyView(refreshed),beforeMoney);
    app.closeTestDatabase();
    assert.equal((await readFile(databaseFile)).subarray(0,16).toString(),'SQLite format 3\0');
    const reopenedState=await ledger(3);
    assert.deepEqual(moneyView(reopenedState),beforeMoney);
    assert.deepEqual(await financialSources(),beforeSources,'Display edits must not alter document, Treasury, or receipt financial fields');
    assert.deepEqual(cashView(await treasury()),beforeCash,'Every wallet and running Treasury balance remains unchanged');
    assert.deepEqual(await ledger(2),beforeOther,'An unrelated client remains identical');
    for(const label of labels) {
      const row=reopenedState.entries.find(entry=>entry.key===label.key);
      assert.equal(row.description,label.name);assert.equal(row.category,label.category);
      assert.equal(row.descriptionOverride,true);assert.equal(row.categoryOverride,true);
    }

    const report=app.clientStatementReport(reopenedState.accounts.find(row=>row.clientId===3),reopenedState.entries,{year:2026,periodLabel:'ديسمبر 2026 · Verification fixture',currency:'EGP'});
    const assets={logo:'data:image/png;base64,'+(await readFile('public/fmg-logo-pdf.png')).toString('base64'),regularFont:(await readFile('public/arial.ttf')).toString('base64'),boldFont:(await readFile('public/arial-bold.ttf')).toString('base64')};
    const artifactDir='work/ledger-label-verification';await mkdir(artifactDir,{recursive:true});
    const xlsxFile=path.join(artifactDir,'client-statement.xlsx'),pdfFile=path.join(artifactDir,'client-statement.pdf');
    const workbook=await app.createFinanceWorkbook(report,assets);
    await writeFile(xlsxFile,await workbook.xlsx.writeBuffer());
    const reopenedWorkbook=new ExcelJS.Workbook();await reopenedWorkbook.xlsx.readFile(xlsxFile);
    const sheet=reopenedWorkbook.getWorksheet('FMG Finance');
    assert.equal(sheet.getImages().length,1);assert.equal(sheet.views[0].rightToLeft,false);
    assert.deepEqual(Array.from({length:7},(_,index)=>sheet.getCell(8,index+1).value),['Date','Category / Source','Description','Reference / Payment Method','Debit','Credit','Running Balance']);
    assert.equal(sheet.getCell('A1').value,'Account Statement · Verification brand');
    const cellStrings=[];sheet.eachRow(row=>row.eachCell(cell=>{if(typeof cell.value==='string')cellStrings.push(cell.value);}));
    for(const oldLabel of oldLabels)assert.equal(cellStrings.some(text=>text.includes(oldLabel)),false,'Old names must be absent from the actual exported workbook');
    for(const [index,line] of reopenedState.entries.entries()) {
      const row=sheet.getRow(9+index);
      assert.equal(row.getCell(2).value,`${line.category}\n${line.sourceLabel}`);
      assert.equal(row.getCell(3).value,line.description);
      assert.ok(row.height>=line.description.split('\n').length*15+9,'Explicit description lines must have enough height in the actual XLSX');
      assert.equal(row.getCell(5).value,line.debitCents/100);
      assert.equal(row.getCell(6).value,line.creditCents/100);
      assert.equal(row.getCell(7).value,line.balanceCents/100);
      assert.equal(row.getCell(1).value.toISOString().slice(0,10),line.date);
    }
    assert.equal(sheet.getCell('F11').value,-23.45,'The actual XLSX keeps negative credit as a signed number');
    assert.equal(sheet.getCell('G11').value,443.21);
    const pdf=await app.createFinancePdf(report,assets);
    await writeFile(pdfFile,new Uint8Array(pdf.output('arraybuffer')));
    assert.equal((await readFile(pdfFile)).subarray(0,5).toString(),'%PDF-');assert.equal(pdf.getNumberOfPages(),1);
    const expected={fixtureOnly:true,diskPersistence:true,financialSourcesUnchanged:true,treasuryWalletsUnchanged:true,unrelatedClientUnchanged:true,direction:report.direction,language:report.language,columnLabels:report.columns.map(column=>column.label),pdfPages:pdf.getNumberOfPages(),oldLabels,labels,rows:report.rows,summary:report.summary,account:reopenedState.accounts.find(row=>row.clientId===3),treasury:beforeCash,artifacts:{pdf:path.resolve(pdfFile),xlsx:path.resolve(xlsxFile)}};
    const expectedFile=path.join(artifactDir,'reportexpected.json');await writeFile(expectedFile,JSON.stringify(expected,null,2));
    console.log(JSON.stringify({verification:'ledger-label-export',passed:true,pdf:path.resolve(pdfFile),xlsx:path.resolve(xlsxFile),expected:path.resolve(expectedFile),rows:report.rows.length,pdfPages:pdf.getNumberOfPages(),balanceCents:44321}));
  });
});
