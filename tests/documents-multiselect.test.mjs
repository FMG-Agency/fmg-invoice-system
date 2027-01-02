import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {DataPanel, ClientsPanel} from './app/components/FmgSystem'; export {WorkOrderPanel} from './app/components/WorkOrderPanel'; export {ProductionDirectoryPanel} from './app/components/ProductionDirectoryPanel';", resolveDir: process.cwd()},
  outfile: 'work/documents-multiselect-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'document-multiselect-fixture', setup(builder) {
    builder.onLoad({filter: /FmgSystem\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {DataPanel, ClientsPanel};`, loader: 'tsx'}));
    builder.onResolve({filter: /^react$/}, ({namespace}) => namespace === 'document-multiselect-fixture'
      ? {path: 'react', external: true} : {path: 'hooks', namespace: 'document-multiselect-fixture'});
    builder.onResolve({filter: /\.css$|^next\/image$/}, ({path}) => ({path: path.endsWith('.css') ? 'css' : 'image', namespace: 'document-multiselect-fixture'}));
    builder.onResolve({filter: /^react-hook-form$/}, () => ({path: 'form', namespace: 'document-multiselect-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'document-multiselect-fixture'}, ({path}) => ({contents: path === 'css' ? 'export default {};'
      : path === 'image' ? 'export default function Image(){return null;}'
        : path === 'form' ? 'export const useForm = ({defaultValues}) => ({watch: key => defaultValues[key], handleSubmit: handler => handler});'
        : `export * from 'react'; export {default} from 'react';
           export const useState = initial => globalThis.documentMultiselectHooks.useState(initial);
           export const useMemo = callback => callback();
           export const useEffect = () => {};
           export const useRef = initial => ({current: initial});
           export const useContext = () => true;
           export const useId = () => 'fixture';`}));
  }}],
});
const {DataPanel, ClientsPanel, WorkOrderPanel, ProductionDirectoryPanel} = await import('../work/documents-multiselect-test.mjs');

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node?.props) return [];
  return [node, ...elements(node.props.children)];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (node == null || typeof node === 'boolean') return '';
  return typeof node === 'object' ? text(node.props?.children) : String(node);
}
function harness(Component, props, serverState) {
  const slots = [], queue = [];
  let cursor = 0, nextIsLoading = false;
  const hooks = {useState(initial) {
    const index = cursor++;
    if (!(index in slots)) {
      let value = typeof initial === 'function' ? initial() : initial;
      if (serverState && value && Array.isArray(value.orders) && Array.isArray(value.crew)) {
        value = {...value, ...serverState};
        nextIsLoading = true;
      } else if (nextIsLoading) {
        assert.equal(value, true, 'Server-backed panels start in the loading state');
        value = false;
        nextIsLoading = false;
      }
      slots[index] = value;
    }
    return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
  }};
  const render = () => {cursor = 0; globalThis.documentMultiselectHooks = hooks; return Component(props);};
  const nodes = () => elements(render());
  const flush = () => {while (queue.length) queue.shift()();};
  const filter = label => {
    const found = nodes().find(node => node.props.ariaLabel === label);
    assert.ok(found, `Filter ${label} exists`);
    return found;
  };
  return {props, nodes, filter, flush,
    choose(label, values) {filter(label).props.onChange(values); flush();},
    click(match) {const button = nodes().find(node => node.type === 'button' && match(text(node))); assert.ok(button); button.props.onClick(); flush();},
  };
}

const categoryLabel = 'Filter documents by category';
const statusLabel = 'Filter documents by account or quotation status';
const document = (id, categoryId, type, status, total, overrides = {}) => ({
  id, categoryId, type, status, total, currency: 'EGP', generatedCode: `Fixture-${id}`,
  clientId: 10, clientName: 'Synthetic client', companyName: 'Synthetic client', ownerName: 'Owner',
  categoryName: `Category ${categoryId}`, categoryPrefix: `C${categoryId}`, createdByName: 'Fixture',
  date: `2027-01-0${id}`, ...overrides,
});
function archive() {
  const documents = [
    document(1, 1, 'quotation', 'Draft', 100),
    document(2, 2, 'quotation', 'Sent', 200),
    document(3, 3, 'quotation', 'Approved', 300, {currency: 'USD'}),
    document(4, 1, 'invoice', 'Draft', 400),
    document(5, 2, 'invoice', 'Paid', 500, {ledgerPosted: true}),
  ];
  const deletedDocuments = [document(6, 2, 'quotation', 'Draft', 600, {deletedAt: '2027-01-07'})];
  const props = {state: {documents, deletedDocuments, categories: [1, 2, 3].map(id => ({id, name: `Category ${id}`}))}, busy: false, canSendInvoices: true, canConvert: false,
    showToast() {}, editDocument() {}, openWorkOrder() {}, mutate() {throw new Error('Filtering must not mutate data');}};
  const form = harness(DataPanel, props);
  const rows = () => elements(form.nodes().find(node => node.type === 'tbody')).filter(node => node.type === 'tr').map(node => Number(node.key));
  const totals = () => elements(form.nodes().find(node => node.props.className === 'filtered-value')).filter(node => node.type === 'strong').map(text);
  return {...form, rows, totals};
}
const money = (value, currency = 'EGP') => new Intl.NumberFormat('en-EG', {style: 'currency', currency, maximumFractionDigits: 0}).format(value);

test('All Data combines category choices with OR and status filters with AND; totals and counts follow visible rows', () => {
  const form = archive();
  const original = structuredClone(form.props.state);
  assert.deepEqual(form.rows(), [6, 5, 4, 3, 2, 1]);
  assert.deepEqual(form.totals().sort(), [money(1200), money(300, 'USD')].sort());
  form.choose(categoryLabel, ['1', '2']);
  assert.deepEqual(form.rows(), [6, 5, 4, 2, 1]);
  assert.deepEqual(form.totals(), [money(1200)], 'Deleted documents remain visible but never add to financial totals');
  assert.equal(form.filter(statusLabel).props.allLabel, 'All records - 5');

  form.choose(statusLabel, ['Draft', 'Sent']);
  assert.deepEqual(form.rows(), [2, 1]);
  assert.deepEqual(form.totals(), [money(300)]);
  assert.deepEqual(form.filter(categoryLabel).props.options.map(option => option.label), ['Category 1 - 1', 'Category 2 - 1', 'Category 3 - 0']);
  assert.deepEqual(form.filter(categoryLabel).props.value, ['1', '2']);
  assert.deepEqual(form.filter(statusLabel).props.value, ['Draft', 'Sent']);

  form.choose(statusLabel, ['Draft', 'ledger-posted']);
  assert.deepEqual(form.rows(), [5, 1]);
  assert.deepEqual(form.totals(), [money(600)]);
  assert.deepEqual(form.props.state, original, 'Filter changes never alter stored documents, amounts or statuses');
});

test('clearing multi-filters restores all rows and document-type navigation keeps its original single-tab behavior', () => {
  const form = archive();
  form.choose(categoryLabel, ['1', '2']);
  form.choose(statusLabel, ['Draft', 'Sent']);
  form.click(caption => caption.startsWith('Invoices'));
  assert.deepEqual(form.rows(), [5, 4]);
  assert.deepEqual(form.filter('Filter invoices by client account').props.value, [], 'Type navigation resets incompatible statuses');
  assert.deepEqual(form.filter(categoryLabel).props.value, ['1', '2']);
  form.choose('Filter invoices by client account', ['ledger-posted', 'ledger-pending']);
  assert.deepEqual(form.rows(), [5, 4]);
  form.click(caption => caption.startsWith('All documents'));
  form.choose(categoryLabel, []);
  assert.deepEqual(form.rows(), [6, 5, 4, 3, 2, 1]);
  assert.deepEqual(form.filter(statusLabel).props.value, []);
  assert.equal(form.nodes().filter(node => node.type === 'select' && String(node.props['aria-label']).startsWith('Quotation status for')).length, 3, 'Editing a quotation status remains single-choice');
});

test('archive search intersects multi-filters and a data refresh retains selections', () => {
  const form = archive();
  form.choose(categoryLabel, ['1', '2']);
  form.choose(statusLabel, ['Draft', 'Sent']);
  const search = form.nodes().find(node => node.type === 'input' && node.props.placeholder === 'Search code, client or creator');
  search.props.onChange({target: {value: 'Fixture-2'}}); form.flush();
  assert.deepEqual(form.rows(), [2]);
  form.props.state = structuredClone(form.props.state);
  assert.deepEqual(form.rows(), [2]);
  assert.deepEqual(form.filter(categoryLabel).props.value, ['1', '2']);
  assert.deepEqual(form.filter(statusLabel).props.value, ['Draft', 'Sent']);
  assert.deepEqual(form.totals(), [money(200)]);
});

test('client-directory type filters combine retainer/project clients and intersect name search without changing client data', () => {
  const clients = [
    {id: 1, clientType: 'retainer', monthlyFee: 1000},
    {id: 2, clientType: 'project', monthlyFee: 0},
    {id: 3, clientType: '', monthlyFee: 500},
  ].map(client => ({...client, name: `Brand ${client.id}`, companyName: '', ownerName: '', phone: '', email: '', activity: '', agencyKey: 'fmg', lifecycleStatus: 'active', trialEnabled: false, startDate: '', paymentSchedule: ''}));
  const original = structuredClone(clients);
  const form = harness(ClientsPanel, {clients, busy: false, showToast() {}, mutate() {throw new Error('Filtering never saves');}});
  const rows = () => elements(form.nodes().find(node => node.type === 'tbody')).filter(node => node.type === 'tr').map(node => Number(node.key));
  assert.deepEqual(rows(), [1, 2, 3]);
  form.choose('Filter client type', ['retainer']);
  assert.deepEqual(rows(), [1, 3], 'Legacy monthly-fee clients retain their inferred type');
  form.choose('Filter client type', ['retainer', 'project']);
  assert.deepEqual(rows(), [1, 2, 3]);
  const search = form.nodes().find(node => node.type === 'input' && node.props['aria-label'] === 'Search the client directory');
  search.props.onChange({target: {value: 'Brand 2'}}); form.flush();
  assert.deepEqual(rows(), [2]);
  form.choose('Filter client type', []);
  assert.deepEqual(rows(), [2]);
  assert.deepEqual(clients, original);
});

test('client-directory empty state still distinguishes a new directory from an unmatched filter', () => {
  const form = harness(ClientsPanel, {clients: [], busy: false, showToast() {}, mutate() {throw new Error('No write expected');}});
  assert.ok(form.nodes().some(node => node.props.title === 'Build your client directory' && node.props.action));
  form.choose('Filter client type', ['retainer']);
  assert.ok(form.nodes().some(node => node.props.title === 'No matching clients' && !node.props.action));
  form.choose('Filter client type', []);
  assert.ok(form.nodes().some(node => node.props.title === 'Build your client directory' && node.props.action));
});

test('work-order stages support multiple choices while shoot-date order and date/search filters remain intact', () => {
  const orders = [
    {id: 1, status: 'pending_production', workDate: '2027-01-02'},
    {id: 2, status: 'final_approved', workDate: '2027-01-04'},
    {id: 3, status: 'pending_content', workDate: '2027-01-03'},
  ].map(order => ({...order, clientName: `Client ${order.id}`, code: `WO-${order.id}`, createdAt: '2027-01-01T12:00:00', bundles: [], addons: [], productionOptions: [], createdByName: 'Fixture', productionManagerName: '', operationManagerName: ''}));
  const form = harness(WorkOrderPanel, {showToast() {}, onWorkspaceChanged() {}, onOpenDraftInvoice() {}}, {orders, role: 'viewer', pendingProductionCount: 1, finalApprovedCount: 1});
  const rows = () => form.nodes().filter(node => node.type === 'button' && node.props['aria-controls']?.startsWith('work-order-details-')).map(node => Number(node.props['aria-controls'].split('-').at(-1)));
  assert.deepEqual(rows(), [2, 3, 1]);
  form.choose('Filter work orders by stage', ['pending_production', 'final_approved']);
  assert.deepEqual(rows(), [2, 1]);
  const dates = form.nodes().filter(node => node.type === 'input' && node.props.type === 'date');
  dates[0].props.onChange({target: {value: '2027-01-03'}}); form.flush();
  assert.deepEqual(rows(), [2]);
  form.choose('Filter work orders by stage', []);
  assert.deepEqual(rows(), [2, 3]);
  assert.equal(form.nodes().find(node => node.type === 'select' && node.props['aria-label'] === 'Sort work orders by').props.value, 'production_date');
});

test('model groups combine without changing the separate photographer/location sections', () => {
  const crew = [
    {id: 1, category: 'model', modelGroup: 'stories'},
    {id: 2, category: 'model', modelGroup: 'ugc'},
    {id: 3, category: 'model', modelGroup: 'foreign'},
    {id: 4, category: 'photographer', modelGroup: 'egyptian'},
  ].map(member => ({...member, name: `Person ${member.id}`, phone: '', notes: '', active: true, hourlyRate: null, dailyRate: null, modelNationality: 'egyptian'}));
  const form = harness(ProductionDirectoryPanel, {showToast() {}}, {crew, canManageDirectory: false});
  const names = () => form.nodes().filter(node => node.type === 'h3').map(text);
  assert.deepEqual(names(), ['Person 1', 'Person 2', 'Person 3']);
  form.choose('Filter model groups', ['stories', 'ugc']);
  assert.deepEqual(names(), ['Person 1', 'Person 2']);
  form.click(caption => caption.startsWith('Photographers'));
  assert.deepEqual(names(), ['Person 4']);
  form.click(caption => caption.startsWith('Models'));
  assert.deepEqual(names(), ['Person 1', 'Person 2']);
  form.choose('Filter model groups', []);
  assert.deepEqual(names(), ['Person 1', 'Person 2', 'Person 3']);
});
