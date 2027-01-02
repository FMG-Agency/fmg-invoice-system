import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {PlanningForm, ClientPortalAdmin} from './app/components/ClientPortalPanel'; export {RequestsPanel} from './app/components/RequestsPanel';", resolveDir: process.cwd()},
  outfile: 'work/people-selects-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'people-selection-hooks', setup(builder) {
    builder.onLoad({filter: /ClientPortalPanel\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {PlanningForm};`, loader: 'tsx'}));
    builder.onResolve({filter: /^react$|\.module\.css$|^next\/image$|^\.\/(TasksPanel|ProductArrivals|NotificationCenter|RequestLimitsPanel|MultiSelectFilter)$/}, ({path}) => ({path, namespace: 'people-selection-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'people-selection-fixture'}, ({path}) => ({contents:
      path.endsWith('.css') ? 'export default {};' : path === 'next/image' ? 'export default function Image(){return null;}' : path !== 'react' ? `export const ${path === './TasksPanel' ? 'TaskWorkspace' : path.slice(2)} = () => null;` : `
        export const Fragment = Symbol.for('react.fragment');
        export const useState = initial => globalThis.peopleSelectionHooks.useState(initial);
        export const useRef = initial => globalThis.peopleSelectionHooks.useRef(initial);
        export const useEffect = callback => globalThis.peopleSelectionHooks.useEffect(callback);
        export const useMemo = callback => callback();`
    }));
  }}],
});
const {PlanningForm, ClientPortalAdmin, RequestsPanel} = await import('../work/people-selects-test.mjs');

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node?.props) return [];
  return [node, ...elements(node.props.children)];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  return text(node.props?.children);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
const response = data => ({ok: true, json: async () => data});
const settle = () => new Promise(resolve => setImmediate(resolve));

// Execute the real component callbacks with queued updates and deferred network
// responses. A controlled select must keep the chosen value while saving and
// restore its confirmed value if saving fails, without changing another row.
function harness(Component, props, initialSlots = {}) {
  const slots = [];
  const queue = [];
  const effects = [];
  let cursor = 0;
  let mounted = false;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = index in initialSlots ? initialSlots[index] : typeof initial === 'function' ? initial() : initial;
      return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = {current: initial};
      return slots[index];
    },
    useEffect(callback) {if (!mounted) effects.push(callback);},
  };
  const flush = () => {while (queue.length) queue.shift()();};
  const render = () => {flush(); cursor = 0; globalThis.peopleSelectionHooks = hooks; const result = Component(props); mounted = true; return result;};
  const nodes = () => elements(render());
  const select = (caption, index = 0) => {
    const labels = nodes().filter(node => node.type === 'label' && text(Array.isArray(node.props.children) ? node.props.children[0] : node.props.children).trim() === caption);
    const field = elements(labels[index]).find(node => node.type === 'select');
    assert.ok(field, `Select ${caption} ${index} exists`);
    return field;
  };
  const change = (caption, value, index = 0) => {
    const field = select(caption, index);
    const target = {value: String(value)};
    const event = {target, currentTarget: target};
    field.props.onChange(event);
    target.value = String(field.props.value);
    event.currentTarget = null;
    flush();
  };
  render();
  return {props, slots, flush, nodes, select, change, effects};
}

function planning(managerId = 1) {
  return {managerId, managers: [{id: 1, displayName: 'First manager'}, {id: 2, displayName: 'Second manager'}], designers: [], schedules: []};
}

for (const value of ['2', '']) {
  test(`portal manager keeps ${value || 'Unassigned'} selected during save and after confirmation`, async t => {
    const save = deferred();
    let payload;
    t.mock.method(globalThis, 'fetch', (_url, options) => {payload = JSON.parse(options.body); return save.promise;});
    const props = {clientId: 10, year: 2027, month: 1, planning: planning(), update: async request => {
      const result = await request;
      props.planning = result;
    }};
    const form = harness(PlanningForm, props);
    form.change('Account manager', value);
    assert.equal(form.select('Account manager').props.value, value);
    assert.equal(form.select('Account manager').props.disabled, true);
    assert.equal(payload.managerId, value ? Number(value) : null);
    save.resolve(planning(value ? Number(value) : null));
    await settle();
    assert.equal(form.select('Account manager').props.value, value ? Number(value) : '');
    assert.equal(form.select('Account manager').props.disabled, false);
  });
}

test('portal manager save failure restores the confirmed value without leaking to another client', async t => {
  const save = deferred();
  t.mock.method(globalThis, 'fetch', () => save.promise);
  const form = harness(PlanningForm, {clientId: 10, year: 2027, month: 1, planning: planning(), update: request => request});
  form.change('Account manager', '2');
  assert.equal(form.select('Account manager').props.value, '2');
  const otherClient = harness(PlanningForm, {clientId: 20, year: 2027, month: 1, planning: planning(null), update: request => request});
  assert.equal(otherClient.select('Account manager').props.value, '');
  save.reject(new Error('Save failed'));
  await settle();
  assert.equal(form.select('Account manager').props.value, 1);
  assert.equal(form.select('Account manager').props.disabled, false);
  assert.equal(otherClient.select('Account manager').props.value, '');
});

const portalClient = id => ({id, name: `Client ${id}`, companyName: `Brand ${id}`, agencyKey: 'fmg'});
const portalState = id => ({client: portalClient(id), clients: [portalClient(10), portalClient(20)], years: [2027], plans: [], planning: planning()});

test('portal save response cannot overwrite the newly selected client workspace', async () => {
  const initial = portalState(10);
  const form = harness(ClientPortalAdmin, {showToast() {}}, {0: initial, 1: 10, 2: 2027, 3: 1, 4: false});
  const save = deferred();
  const editor = form.nodes().find(node => node.props.onUpdate && node.props.client?.id === 10);
  assert.ok(editor, 'Client logo manager exposes the shared portal save handler');
  const saved = editor.props.onUpdate(save.promise, 'Saved');
  form.change('Active clients (2)', '20');
  // The new client's independent load completes before the previous save.
  const current = portalState(20);
  form.slots[0] = current;
  form.nodes();
  save.resolve(response({...initial, planning: planning(2)}));
  await saved;
  form.flush();
  assert.equal(form.slots[0], current, 'Late save must leave the newly selected client intact');
  assert.equal(form.select('Active clients (2)').props.value, 20);
});

function requestRow(id, reviewerId) {
  return {id, employeeId: id, employeeName: `Employee ${id}`, requesterUserId: 50 + id, requesterName: `Employee ${id}`, assignedReviewerId: reviewerId, type: 'early_leave', status: 'pending', dateFrom: '2027-01-02', dateTo: '2027-01-02', details: 'Permission', durationMinutes: 0};
}
const requestsState = () => ({requests: [requestRow(1, 2), requestRow(2, 3)], reviewers: [{id: 2, displayName: 'Manager Two'}, {id: 3, displayName: 'Manager Three'}], isAdmin: true, userId: 1, employeeId: null, pendingCount: 2});

test('request sharing holds the chosen reviewer during save, confirms it, and can return to administrator only', async t => {
  let save = deferred();
  let payload;
  t.mock.method(globalThis, 'fetch', (_url, options) => {payload = JSON.parse(options.body); return save.promise;});
  const initial = requestsState();
  const form = harness(RequestsPanel, {showToast() {}}, {0: initial, 2: false});
  for (const value of ['3', '']) {
    save = deferred();
    form.change('Share for viewing', value);
    assert.equal(form.select('Share for viewing').props.value, value);
    assert.equal(form.select('Share for viewing').props.disabled, true);
    assert.equal(form.select('Share for viewing', 1).props.value, 3, 'Another request keeps its reviewer');
    assert.deepEqual(payload, {action: 'assign', id: 1, reviewerId: value ? Number(value) : null});
    save.resolve(response({...initial, requests: [requestRow(1, value ? Number(value) : null), requestRow(2, 3)]}));
    await settle();
    assert.equal(form.select('Share for viewing').props.value, value ? Number(value) : '');
    assert.equal(form.select('Share for viewing').props.disabled, false);
  }
});

test('failed reviewer save restores only its confirmed selection and shows the error', async t => {
  const save = deferred();
  const messages = [];
  t.mock.method(globalThis, 'fetch', () => save.promise);
  const form = harness(RequestsPanel, {showToast: message => messages.push(message)}, {0: requestsState(), 2: false});
  form.change('Share for viewing', '3');
  assert.equal(form.select('Share for viewing').props.value, '3');
  save.reject(new Error('Server unavailable'));
  await settle();
  assert.equal(form.select('Share for viewing').props.value, 2);
  assert.equal(form.select('Share for viewing').props.disabled, false);
  assert.equal(form.select('Share for viewing', 1).props.value, 3);
  assert.deepEqual(messages, ['Server unavailable']);
});

test('late background request refresh cannot undo a saved reviewer selection', async t => {
  const initialLoad = deferred();
  const pollingLoad = deferred();
  const save = deferred();
  let refresh;
  let getCount = 0;
  t.mock.method(globalThis, 'fetch', (_url, options) => options.method === 'POST' ? save.promise : (++getCount === 1 ? initialLoad.promise : pollingLoad.promise));
  const oldWindow = globalThis.window;
  globalThis.window = {setInterval: callback => {refresh = callback; return 1;}, clearInterval() {}};
  const initial = requestsState();
  const form = harness(RequestsPanel, {showToast() {}}, {0: initial, 2: false});
  const cleanups = form.effects.map(effect => effect());
  t.after(() => {cleanups.forEach(cleanup => cleanup?.()); globalThis.window = oldWindow;});
  form.change('Share for viewing', '3');
  refresh(); // Also cover a poll that begins while the save is in flight.
  save.resolve(response({...initial, requests: [requestRow(1, 3), requestRow(2, 3)]}));
  await settle();
  assert.equal(form.select('Share for viewing').props.value, 3);
  initialLoad.resolve(response(initial));
  pollingLoad.resolve(response(initial));
  await settle();
  assert.equal(form.select('Share for viewing').props.value, 3, 'Old GET responses must not undo the successful POST');
});
