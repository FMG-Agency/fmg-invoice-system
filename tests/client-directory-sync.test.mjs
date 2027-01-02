import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile, readdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {TreasuryPanel} from './app/components/TreasuryPanel'; export {ClientLedgerPanel} from './app/components/ClientLedgerPanel'; export {LedgerTreasuryEditor} from './app/components/LedgerTreasuryEditor';", resolveDir: process.cwd()},
  outfile: 'work/client-directory-sync-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'directory-sync-fixture', setup(builder) {
    builder.onResolve({filter: /^react$|\.module\.css$|^\.\/(MultiSelectFilter|FinanceExportButton|LedgerTreasuryEditor|WorkspacePane)$/}, ({path}) => ({path, namespace: 'directory-sync'}));
    builder.onLoad({filter: /.*/, namespace: 'directory-sync'}, ({path}) => ({contents: path.endsWith('.css') ? 'export default {};' : path === 'react' ? `
      export const Fragment = Symbol.for('react.fragment');
      export const useState = value => globalThis.directorySyncHooks.useState(value);
      export const useRef = value => globalThis.directorySyncHooks.useRef(value);
      export const useId = () => globalThis.directorySyncHooks.useId();
      export const useMemo = (callback, deps) => globalThis.directorySyncHooks.useMemo(callback, deps);
      export const useCallback = (callback, deps) => globalThis.directorySyncHooks.useMemo(() => callback, deps);
      export const useEffect = (callback, deps) => globalThis.directorySyncHooks.useEffect(callback, deps);
    ` : path === './WorkspacePane' ? 'export const useWorkspaceActive = () => true;' : `export function ${path.slice(2)}(){return null;}`}));
  }}],
});
const {TreasuryPanel, ClientLedgerPanel, LedgerTreasuryEditor} = await import('../work/client-directory-sync-test.mjs');

const elements = node => Array.isArray(node) ? node.flatMap(elements) : node?.props ? [node, ...elements(node.props.children)] : [];
const text = node => Array.isArray(node) ? node.map(text).join('') : node == null || typeof node === 'boolean' ? '' : typeof node === 'object' ? text(node.props?.children) : String(node);
const sameDeps = (before, after) => before && after && before.length === after.length && before.every((value, index) => Object.is(value, after[index]));
const tick = () => new Promise(resolve => setImmediate(resolve));
const response = data => ({ok: true, status: 200, json: async () => structuredClone(data)});

// Run the real component effects, including cleanup when their dependencies
// change. Delayed responses deliberately ignore abort like a completed network
// request, so the component must refuse stale results itself.
function harness(Component, props) {
  const slots = [], updates = [], pendingEffects = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = {value: typeof initial === 'function' ? initial() : initial};
      return [slots[index].value, next => updates.push(() => {slots[index].value = typeof next === 'function' ? next(slots[index].value) : next;})];
    },
    useRef(initial) {const index = cursor++; if (!(index in slots)) slots[index] = {current: initial}; return slots[index];},
    useId() {const index = cursor++; return `directory-sync-${index}`;},
    useMemo(callback, deps) {const index = cursor++; if (!sameDeps(slots[index]?.deps, deps)) slots[index] = {deps, value: callback()}; return slots[index].value;},
    useEffect(callback, deps) {
      const index = cursor++, previous = slots[index];
      if (sameDeps(previous?.deps, deps)) return;
      slots[index] = {deps, cleanup: previous?.cleanup};
      pendingEffects.push(() => {slots[index].cleanup?.(); slots[index].cleanup = callback();});
    },
  };
  function render() {
    let tree, turns = 0;
    do {
      assert.ok(++turns < 30, 'Component effects settle without a render loop');
      while (updates.length) updates.shift()();
      cursor = 0; globalThis.directorySyncHooks = hooks;
      tree = Component(props);
      while (pendingEffects.length) pendingEffects.shift()();
    } while (updates.length);
    return tree;
  }
  const nodes = () => elements(render());
  const find = (predicate, label = 'control') => {const result = nodes().find(predicate); assert.ok(result, `${label} exists`); return result;};
  const field = label => {
    const wrapper = find(node => node.type === 'label' && text(node.props.children).startsWith(label), label);
    return elements(wrapper).find(node => ['input', 'select', 'textarea'].includes(node.type)) || find(node => node.props.id === wrapper.props.htmlFor, label);
  };
  const change = (control, value) => {control.props.onChange({target: {value}, currentTarget: {value}}); render();};
  const filter = label => find(node => node.type?.name === 'MultiSelectFilter' && node.props.ariaLabel === label, label);
  const choose = (label, values) => {filter(label).props.onChange(values); render();};
  const click = label => {find(node => node.type === 'button' && (node.props['aria-label'] === label || text(node).trim() === label), label).props.onClick(); render();};
  const settle = async () => {await tick(); render(); await tick(); render();};
  const unmount = () => {for (const slot of slots) slot?.cleanup?.();};
  render();
  return {props, render, nodes, find, field, change, filter, choose, click, settle, unmount};
}

function network(t) {
  t.mock.timers.enable({apis: ['Date'], now: new Date('2027-01-02T12:00:00Z')});
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, options = {}) => new Promise((resolve, reject) => {requests.push({url, options, resolve: data => resolve(response(data)), reject});}));
  return requests;
}
const oldClient = {id: 1, name: 'Existing client'};
const newClient = {id: 2, name: 'New directory client'};
const treasuryData = (clients = [oldClient]) => ({month: '2027-01', version: 4, openingSet: true, openingCents: 100000, incomeCents: 0, expenseCents: 0, closingCents: 100000, previousMonth: '2026-12', previousClosingCents: null, previousBalances: null, balances: [], clients, orders: [], methods: [{id: 1, name: 'InstaPay'}, {id: 2, name: 'نقدي'}], categories: [{id: 1, kind: 'income', name: 'Clients'}], subcategories: [{id: 11, categoryId: 1, name: 'Retainers'}], entries: [], transfers: []});
const account = (clientId, status = 'active') => ({clientId, status, name: clientId === 1 ? oldClient.name : newClient.name, agencyKey: 'fmg', activity: 'Brand', monthlyFeeCents: 10000, paymentSchedule: '25', openingCents: 10000, debitCents: 20000, creditCents: 5000, balanceCents: 25000, annualPlanCents: 0, selectedPlanCents: 0, startDate: '', contractStatus: '', relationshipStage: '', notes: '', profileVersion: 1});
const ledgerData = (accounts = [account(1)]) => ({year: 2027, month: null, clientId: null, currency: 'EGP', currencies: ['EGP', 'USD'], accounts, entries: [], invoices: [], plans: [], totals: {openingCents: 10000, debitCents: 20000, creditCents: 5000, balanceCents: 25000, dueCents: 25000, advanceCents: 0}, importInfo: null});
const clientOptions = ui => elements(ui.field('العميل')).filter(node => node.type === 'option').map(node => text(node));

test('client creation refreshes an already-open treasury without losing its draft, selected client or filters', async t => {
  const requests = network(t), ui = harness(TreasuryPanel, {showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  requests[0].resolve(treasuryData()); await ui.settle();
  const month = ui.find(node => node.props['aria-label'] === 'شهر الخزنة').props.value;
  ui.choose('نوع الحركة', ['income']); ui.choose('فلترة التصنيف الرئيسي', ['1']); ui.choose('طريقة الدفع', ['2']);
  ui.change(ui.find(node => node.props['aria-label'] === 'بحث في الحركات'), 'Existing search');
  ui.click('إضافة إيراد');
  ui.change(ui.field('التاريخ'), `${month}-02`); ui.change(ui.field('المبلغ · EGP'), '1234.50'); ui.change(ui.field('البيان'), 'Unsaved treasury description'); ui.change(ui.field('العميل'), '1');
  ui.find(node => node.type?.name === 'OptionField' && node.props.label === 'طريقة الدفع').props.onChange('2'); ui.render();
  ui.props.clientRevision = 'after'; ui.render();
  assert.equal(requests.length, 2, 'A client-only change refreshes the mounted page');
  requests[1].resolve(treasuryData([oldClient, newClient])); await ui.settle();
  assert.ok(clientOptions(ui).includes(newClient.name));
  assert.equal(ui.field('العميل').props.value, '1');
  assert.equal(ui.field('التاريخ').props.value, `${month}-02`);
  assert.equal(ui.field('المبلغ · EGP').props.value, '1234.50');
  assert.equal(ui.field('البيان').props.value, 'Unsaved treasury description');
  assert.equal(ui.find(node => node.type?.name === 'OptionField' && node.props.label === 'طريقة الدفع').props.value, '2');
  assert.deepEqual(ui.filter('نوع الحركة').props.value, ['income']);
  assert.deepEqual(ui.filter('فلترة التصنيف الرئيسي').props.value, ['1']);
  assert.deepEqual(ui.filter('طريقة الدفع').props.value, ['2']);
  assert.equal(ui.find(node => node.props['aria-label'] === 'بحث في الحركات').props.value, 'Existing search');
  assert.equal(ui.find(node => node.props['aria-label'] === 'شهر الخزنة').props.value, month);
});

test('a stale treasury response cannot remove a client saved after the request started', async t => {
  const requests = network(t), ui = harness(TreasuryPanel, {showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  ui.props.clientRevision = 'after'; ui.render();
  assert.equal(requests.length, 2); assert.equal(requests[0].options.signal.aborted, true);
  requests[1].resolve(treasuryData([oldClient, newClient])); await ui.settle();
  requests[0].resolve(treasuryData()); await ui.settle();
  ui.click('إضافة إيراد'); assert.ok(clientOptions(ui).includes(newClient.name));
});

test('a failed client refresh keeps the treasury draft and last loaded clients available', async t => {
  const requests = network(t), ui = harness(TreasuryPanel, {showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  requests[0].resolve(treasuryData()); await ui.settle(); ui.click('إضافة إيراد');
  ui.change(ui.field('البيان'), 'Keep this unsaved entry'); ui.change(ui.field('المبلغ · EGP'), '77.20');
  ui.props.clientRevision = 'after'; ui.render(); requests[1].reject(new Error('Fixture refresh unavailable')); await ui.settle();
  assert.ok(clientOptions(ui).includes(oldClient.name));
  assert.equal(ui.field('البيان').props.value, 'Keep this unsaved entry'); assert.equal(ui.field('المبلغ · EGP').props.value, '77.20');
  assert.match(text(ui.render()), /Fixture refresh unavailable/);
});

test('client ledger refresh adds the new account while preserving search, sorting and profile edits', async t => {
  const requests = network(t), ui = harness(ClientLedgerPanel, {initialTab: 'accounts', showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  requests[0].resolve(ledgerData()); await ui.settle();
  ui.change(ui.find(node => node.props['aria-label'] === 'بحث في حسابات العملاء'), 'client');
  ui.change(ui.find(node => node.props['aria-label'] === 'ترتيب حسابات العملاء'), 'name');
  ui.choose('حالة العميل', ['active', 'hold']); ui.click(`تعديل بيانات ${oldClient.name}`);
  ui.change(ui.field('ملاحظات'), 'Unsaved finance note');
  ui.props.clientRevision = 'after'; ui.render(); assert.equal(requests.length, 2);
  requests[1].resolve(ledgerData([account(1), account(2)])); await ui.settle();
  assert.match(text(ui.render()), /New directory client/);
  assert.equal(ui.find(node => node.props['aria-label'] === 'بحث في حسابات العملاء').props.value, 'client');
  assert.equal(ui.find(node => node.props['aria-label'] === 'ترتيب حسابات العملاء').props.value, 'name');
  assert.deepEqual(ui.filter('حالة العميل').props.value, ['active', 'hold']);
  assert.equal(ui.field('ملاحظات').props.value, 'Unsaved finance note');
  const exports = ui.nodes().find(node => node.type?.name === 'FinanceExportButton' && !node.props.label).props.getReport();
  assert.deepEqual(exports.rows.map(row => row.name).sort(), [oldClient.name, newClient.name].sort());
});

test('client ledger ignores an old response after its directory revision has changed', async t => {
  const requests = network(t), ui = harness(ClientLedgerPanel, {initialTab: 'home', showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  ui.props.clientRevision = 'after'; ui.render(); assert.equal(requests.length, 2);
  assert.equal(requests[0].options.signal.aborted, true);
  requests[1].resolve(ledgerData([account(1), account(2)])); await ui.settle();
  requests[0].resolve(ledgerData()); await ui.settle();
  assert.match(text(ui.render()), /New directory client/);
});

test('client ledger retains its last loaded accounts and unsaved edits if directory refresh fails', async t => {
  const requests = network(t), ui = harness(ClientLedgerPanel, {initialTab: 'accounts', showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  requests[0].resolve(ledgerData()); await ui.settle(); ui.click(`تعديل بيانات ${oldClient.name}`);
  ui.change(ui.field('ملاحظات'), 'Do not discard this note');
  ui.props.clientRevision = 'after'; ui.render(); requests[1].reject(new Error('Fixture ledger unavailable')); await ui.settle();
  assert.match(text(ui.render()), /Existing client/); assert.match(text(ui.render()), /Fixture ledger unavailable/);
  assert.equal(ui.field('ملاحظات').props.value, 'Do not discard this note');
});

test('treasury waits for an in-flight save then refreshes a changed client directory exactly once', async t => {
  const requests = network(t), ui = harness(TreasuryPanel, {showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  requests[0].resolve(treasuryData()); await ui.settle(); ui.click('إضافة إيراد');
  ui.change(ui.field('البيان'), 'Saved income'); ui.change(ui.field('المبلغ · EGP'), '55');
  const saving = ui.find(node => node.type === 'form').props.onSubmit({preventDefault() {}}); ui.render();
  assert.equal(requests.length, 2); assert.equal(requests[1].options.method, 'POST');
  ui.props.clientRevision = 'after'; ui.render();
  assert.equal(requests.length, 2, 'Directory loading waits for the financial save');
  requests[1].resolve({...treasuryData(), version: 5}); await saving; await ui.settle();
  assert.equal(requests.length, 3, 'The pending directory revision is fetched after saving');
  requests[2].resolve({...treasuryData([oldClient, newClient]), version: 5}); await ui.settle();
  ui.click('إضافة إيراد'); assert.ok(clientOptions(ui).includes(newClient.name));
  ui.render(); ui.render(); assert.equal(requests.length, 3, 'Renders do not create a reload loop');
});

test('the linked treasury editor accepts fresh client options without reloading or resetting money and description edits', async t => {
  const requests = network(t), ui = harness(LedgerTreasuryEditor, {transactionId: 11, clientId: 1, treasuryEntryId: 'receipt', clientOptions: [oldClient], onClose() {}, onSaved() {}}); t.after(ui.unmount);
  requests[0].resolve({state: treasuryData(), entry: {id: 'receipt', date: '2027-01-02', kind: 'income', categoryId: 1, subcategoryId: 11, methodId: 1, amountCents: 50000, description: 'Original receipt', party: '', reference: '', clientId: 1, workOrderId: null, postToClientAccount: true}, ledger: {description: null, category: null, defaultCategory: 'Receipt'}}); await ui.settle();
  ui.change(ui.field('المبلغ · EGP'), '725.25'); ui.change(ui.field('البيان في الخزنة'), 'Unsaved linked receipt'); ui.change(ui.field('طريقة الدفع'), '2');
  ui.props.clientOptions = [oldClient, newClient]; ui.render();
  assert.ok(clientOptions(ui).includes(newClient.name)); assert.equal(ui.field('العميل').props.value, '1');
  assert.equal(ui.field('المبلغ · EGP').props.value, '725.25'); assert.equal(ui.field('البيان في الخزنة').props.value, 'Unsaved linked receipt'); assert.equal(ui.field('طريقة الدفع').props.value, '2');
  assert.equal(requests.length, 1, 'Client list changes never reload the financial source draft');
});

for (const mode of ['entry', 'opening']) test(`directory refresh preserves the treasury financial snapshot and expected version during an existing ${mode} edit`, async t => {
  const entry = {id: 'receipt', date: '2027-01-02', kind: 'income', categoryId: 1, subcategoryId: 11, methodId: 1, amountCents: 5000, balanceCents: 105000, description: 'Original income', categoryName: 'Clients', subcategoryName: 'Retainers', methodName: 'InstaPay', party: '', reference: '', author: 'Fixture', clientId: 1};
  const original = {...treasuryData(), entries: [entry], incomeCents: 5000, closingCents: 105000};
  const requests = network(t), ui = harness(TreasuryPanel, {showToast() {}, clientRevision: 'before'}); t.after(ui.unmount);
  requests[0].resolve(original); await ui.settle();
  if (mode === 'entry') {ui.click('تعديل Original income'); ui.change(ui.field('المبلغ · EGP'), '55.50');}
  else {ui.click('تعديل الرصيد'); ui.change(ui.find(node => node.props['aria-label'] === 'الرصيد الافتتاحي InstaPay'), '1500');}
  ui.props.clientRevision = 'after'; ui.render();
  requests[1].resolve({...original, clients: [oldClient, newClient], version: 99, openingCents: 700000, closingCents: 799900, incomeCents: 99900, entries: [{...entry, amountCents: 99900, balanceCents: 799900}]}); await ui.settle();
  const report = ui.find(node => node.type?.name === 'FinanceExportButton' && node.props.label === 'تصدير الظاهر').props.getReport();
  assert.equal(report.rows.find(row => row.number).income, 50, 'Existing financial entries keep their original snapshot');
  assert.equal(report.rows.at(-1).balance, 1050, 'Directory updates cannot replace the displayed closing balance');
  if (mode === 'entry') {assert.ok(clientOptions(ui).includes(newClient.name)); assert.equal(ui.field('المبلغ · EGP').props.value, '55.50');}
  else assert.equal(ui.find(node => node.props['aria-label'] === 'الرصيد الافتتاحي InstaPay').props.value, '1500');
  const saving = ui.find(node => node.type === 'form').props.onSubmit({preventDefault() {}}); ui.render();
  const posted = JSON.parse(requests[2].options.body);
  assert.equal(posted.version, 4, 'Saving must use the pre-edit version so concurrent changes still conflict');
  assert.equal(posted.amountCents, mode === 'entry' ? 5550 : 150000);
  requests[2].resolve(original); await saving; await ui.settle();
});

test('new project clients are returned by treasury and client accounts without a separate finance profile', async () => {
  process.env.TURSO_DATABASE_URL = 'file::memory:'; delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.VAPID_PRIVATE_KEY; delete process.env.VAPID_PUBLIC_KEY;
  await build({
    stdin: {contents: `
      export {POST as authenticate} from './app/api/auth/route';
      export {POST as saveClient} from './app/api/state/route';
      export {GET as treasury} from './app/api/treasury/route';
      export {GET as ledger} from './app/api/client-ledger/route';
      export {database, closeSyncFixture} from './app/lib/database';`, resolveDir: process.cwd()},
    outfile: 'work/client-directory-sync-api-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{name: 'isolated-client-sync-db', setup(builder) {
      builder.onLoad({filter: /[\\/]app[\\/]lib[\\/]database\.ts$/}, async ({path}) => ({contents: (await readFile(path, 'utf8')) + '\nexport function closeSyncFixture(){client?.close();client=null;}\n', loader: 'ts'}));
    }}],
  });
  const app = await import('../work/client-directory-sync-api-test.mjs');
  try {
    for (const file of (await readdir('drizzle')).filter(name => name.endsWith('.sql')).sort()) {
      for (const sql of (await readFile(`drizzle/${file}`, 'utf8')).split('--> statement-breakpoint').filter(value => value.trim())) await app.database.prepare(sql).run();
    }
    let cookie = '';
    const request = (url, body) => new Request(`https://fixture.test${url}`, {method: body ? 'POST' : 'GET', headers: {cookie, 'content-type': 'application/json'}, ...(body ? {body: JSON.stringify(body)} : {})});
    const setup = await app.authenticate(request('/api/auth', {action: 'setup', username: 'client-sync-fixture', password: 'FixtureOnly123456'}));
    assert.equal(setup.status, 201); cookie = setup.headers.get('set-cookie').split(';')[0];
    const saved = await app.saveClient(request('/api/state', {action: 'createClient', data: {name: 'New project without finance profile', ownerName: 'Fixture Owner', phone: '01001234567', clientType: 'project', lifecycleStatus: 'active'}}));
    assert.equal(saved.status, 200, await saved.clone().text());
    const client = (await saved.json()).clients.find(value => value.name === 'New project without finance profile'); assert.ok(client);
    const treasury = await app.treasury(request('/api/treasury?month=2027-01'));
    assert.equal(treasury.status, 200, await treasury.clone().text());
    const ledger = await app.ledger(request('/api/client-ledger?year=2027&currency=EGP'));
    assert.equal(ledger.status, 200, await ledger.clone().text());
    assert.ok((await treasury.json()).clients.some(value => value.id === client.id));
    const account = (await ledger.json()).accounts.find(value => value.clientId === client.id); assert.ok(account); assert.equal(account.status, 'active');
    assert.equal(account.balanceCents, 0); assert.equal(account.debitCents, 0); assert.equal(account.creditCents, 0);
    assert.equal(await app.database.prepare('SELECT client_id FROM client_ledger_profiles WHERE client_id=?').bind(client.id).first(), null, 'A directory client needs no manually created ledger profile');
  } finally {app.closeSyncFixture();}
});
