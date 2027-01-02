import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {DataPanel} from './app/components/FmgSystem'; export {ProductionOptionsEditor} from './app/components/WorkOrderPanel';", resolveDir: process.cwd()},
  outfile: 'work/document-selects-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'document-select-fixture', setup(builder) {
    builder.onLoad({filter: /FmgSystem\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {DataPanel};`, loader: 'tsx'}));
    builder.onLoad({filter: /WorkOrderPanel\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {ProductionOptionsEditor};`, loader: 'tsx'}));
    builder.onResolve({filter: /^react$/}, ({namespace}) => namespace === 'document-select-fixture'
      ? {path: 'react', external: true}
      : {path: 'hooks', namespace: 'document-select-fixture'});
    builder.onResolve({filter: /\.css$|^next\/image$/}, ({path}) => ({path: path.endsWith('.css') ? 'css' : 'image', namespace: 'document-select-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'document-select-fixture'}, ({path}) => ({contents: path === 'css' ? 'export default {};'
      : path === 'image' ? 'export default function Image(){return null;}'
        : `export * from 'react'; export {default} from 'react';
           export const useState = initial => globalThis.documentSelectHooks.useState(initial);
           export const useMemo = callback => callback();
           export const useEffect = () => {};`}));
  }}],
});
const {DataPanel, ProductionOptionsEditor} = await import('../work/document-selects-test.mjs');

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

const quotation = (id, status = 'Draft') => ({
  id, type: 'quotation', generatedCode: `Client-QMG${id}`, clientId: 10,
  clientName: 'Synthetic client', companyName: 'Synthetic client', ownerName: 'Owner',
  categoryId: 1, categoryName: 'Media Guide', categoryPrefix: 'MG', createdByName: 'Fixture',
  date: '2027-01-02', total: 100, currency: 'EGP', status,
});

function archiveHarness(documents = [quotation(1), quotation(2)]) {
  const slots = [], queue = [], requests = [], messages = [];
  let cursor = 0;
  const props = {
    state: {documents, deletedDocuments: [], categories: [{id: 1, name: 'Media Guide'}]},
    busy: false, canSendInvoices: true, canConvert: false,
    editDocument() {}, openWorkOrder() {}, showToast: message => messages.push(message),
    mutate: body => new Promise((resolve, reject) => {requests.push({body, resolve, reject});}),
  };
  const hooks = {useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
  }};
  const render = () => {cursor = 0; globalThis.documentSelectHooks = hooks; return DataPanel(props);};
  const flush = () => {while (queue.length) queue.shift()();};
  const select = id => elements(render()).find(node => node.type === 'select' && node.props['aria-label'] === `Quotation status for Client-QMG${id}`);
  const change = (id, value) => {
    const field = select(id);
    assert.ok(field);
    const target = {value};
    const event = {target, currentTarget: target};
    const pending = field.props.onChange(event);
    // Flush queued functional updaters only after the DOM/event are reset.
    target.value = field.props.value;
    event.currentTarget = null;
    flush();
    return pending;
  };
  return {props, select, change, flush, requests, messages};
}

test('quotation status keeps the first selection while saving, scopes it to one row and retains the saved value', async () => {
  const form = archiveHarness();
  const pending = form.change(1, 'Sent');
  assert.deepEqual(form.requests[0].body, {action: 'setDocumentStatus', id: 1, status: 'Sent'});
  assert.equal(form.select(1).props.value, 'Sent');
  assert.equal(form.select(1).props.disabled, true);
  assert.equal(form.select(1).props['aria-busy'], true);
  assert.equal(form.select(2).props.value, 'Draft');
  assert.equal(form.select(2).props.disabled, false);

  // Polling can provide an older server value before this mutation finishes.
  form.props.state = {...form.props.state, documents: form.props.state.documents.map(item => ({...item}))};
  assert.equal(form.select(1).props.value, 'Sent');
  await form.change(1, 'Approved');
  assert.equal(form.requests.length, 1, 'The in-flight row cannot submit a second mutation');
  assert.equal(form.select(1).props.value, 'Sent');

  form.props.state = {...form.props.state, documents: [quotation(1, 'Sent'), quotation(2)]};
  form.requests[0].resolve(form.props.state);
  await pending;
  form.flush();
  assert.equal(form.select(1).props.value, 'Sent');
  assert.equal(form.select(1).props.disabled, false);
  assert.equal(form.select(1).props['aria-busy'], false);
  assert.deepEqual(form.messages, ['Document status updated.']);
});

test('quotation status rolls back on save failure and accepts the next choice on its first attempt', async () => {
  const form = archiveHarness([quotation(1, 'Sent')]);
  const pending = form.change(1, 'Approved');
  assert.equal(form.select(1).props.value, 'Approved');
  form.requests[0].reject(new Error('Synthetic save failure'));
  await pending;
  form.flush();
  assert.equal(form.select(1).props.value, 'Sent');
  assert.equal(form.select(1).props.disabled, false);
  assert.deepEqual(form.messages, ['Synthetic save failure']);

  const retry = form.change(1, 'Rejected');
  assert.equal(form.select(1).props.value, 'Rejected');
  assert.equal(form.requests.length, 2);
  form.props.state = {...form.props.state, documents: [quotation(1, 'Rejected')]};
  form.requests[1].resolve(form.props.state);
  await retry;
  form.flush();
  assert.equal(form.select(1).props.value, 'Rejected');
});

test('invoice rows never expose the quotation status selector', () => {
  const form = archiveHarness([{...quotation(1), type: 'invoice'}]);
  assert.equal(form.select(1), undefined);
});

const crewMember = (id, overrides = {}) => ({id, name: `Crew ${id}`, category: 'photographer', active: true, phone: '', profileUrl: '', ...overrides});
function crewHarness(crew) {
  let options = [{id: 'resource-1', type: 'photographer', crewMemberId: 1, name: 'Saved crew', billingMode: 'included', price: 0}];
  const render = () => ProductionOptionsEditor({options, crew, modelCatalogUrl: '', onChange: next => {options = next;}});
  const select = () => {
    const label = elements(render()).find(node => node.type === 'label' && text(node.props.children?.[0]) === 'Saved talent / crew');
    return elements(label).find(node => node.type === 'select');
  };
  const choose = value => select().props.onChange({target: {value}, currentTarget: {value}});
  return {select, choose, get options() {return options;}};
}

for (const [reason, saved] of [
  ['inactive', crewMember(1, {active: false})],
  ['moved to another category', crewMember(1, {category: 'model'})],
  ['removed from the directory', null],
]) {
  test(`saved crew stays visibly selected when ${reason}, and one replacement choice updates the linked name`, () => {
    const form = crewHarness([...(saved ? [saved] : []), crewMember(2)]);
    const field = form.select();
    assert.equal(field.props.value, '1');
    const savedOption = elements(field).find(node => node.type === 'option' && String(node.props.value) === '1');
    assert.ok(savedOption, 'A saved value must have a matching option instead of falling back to the first person');
    assert.equal(savedOption.props.disabled, true);
    assert.match(text(savedOption), /unavailable/);
    assert.match(text(savedOption), saved ? /Crew 1/ : /Saved crew/);

    form.choose('2');
    assert.equal(form.select().props.value, '2');
    assert.equal(form.options[0].crewMemberId, 2);
    assert.equal(form.options[0].name, 'Crew 2');
    assert.equal(elements(form.select()).some(node => node.type === 'option' && String(node.props.value) === '1'), false);
    form.choose('manual');
    assert.equal(form.select().props.value, 'manual');
    assert.equal(form.options[0].crewMemberId, null);
    assert.equal(form.options[0].name, '');
  });
}

test('an active saved crew member has exactly one selectable option', () => {
  const form = crewHarness([crewMember(1), crewMember(2)]);
  const options = elements(form.select()).filter(node => node.type === 'option' && String(node.props.value) === '1');
  assert.equal(options.length, 1);
  assert.notEqual(options[0].props.disabled, true);
});
