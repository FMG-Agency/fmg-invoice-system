import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {BundlesEditor, AddonsEditor} from './app/components/WorkOrderPanel'; export * from './app/lib/work-order-draft';", resolveDir: process.cwd()},
  outfile: 'work/text-entry-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'editor-test-exports', setup(builder) {
    builder.onLoad({filter: /WorkOrderPanel\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {BundlesEditor, AddonsEditor};`, loader: 'tsx'}));
    builder.onResolve({filter: /\.module\.css$|^next\/image$/}, ({path}) => ({path, namespace: 'editor-test-stub'}));
    builder.onLoad({filter: /.*/, namespace: 'editor-test-stub'}, ({path}) => ({contents: path.endsWith('.css') ? 'export default {};' : 'export default function Image(){return null;}'}));
  }}],
});
const {BundlesEditor, AddonsEditor, draftDetailLines, prepareWorkOrderDraft} = await import('../work/text-entry-test.mjs');

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node?.props) return [];
  return [node, ...elements(node.props.children)];
}

function bundle(id, overrides = {}) {
  return {id: `bundle-${id}`, catalogId: id, name: `Bundle ${id}`, price: 100, inputs: [], outputs: [], bundleTotal: null, ...overrides};
}

// Exercise actual controlled component callbacks, then render the next value just
// as React does. Appending to the returned value reproduces lost spaces/newlines.
function editorHarness(Editor, initial, extra = {}) {
  let selected = initial;
  const render = () => Editor({available: [], selected, onChange: next => {selected = next;}, ...extra});
  const textarea = index => elements(render()).filter(node => node.type === 'textarea')[index];
  const change = (index, value) => textarea(index).props.onChange({target: {value}});
  return {
    get selected() {return selected;},
    value: index => textarea(index).props.value,
    change,
    type(index, text) {
      let expected = textarea(index).props.value;
      for (const char of text) {
        expected += char;
        change(index, textarea(index).props.value + char);
        assert.equal(textarea(index).props.value, expected, `Typing ${JSON.stringify(char)} must preserve the current edit`);
      }
    },
  };
}

test('work-order bundle inputs and outputs retain English/Arabic spaces and blank lines while typing', () => {
  for (const field of [0, 1]) {
    const form = editorHarness(BundlesEditor, [bundle(1)]);
    const text = '  Photographer and camera  \n\nتصوير منتجات جديدة \n10 edited photos\n';
    form.type(field, text);
    assert.equal(form.value(field), text);
    assert.equal(form.value(1 - field), '', 'The other field must remain unchanged');
    form.change(field, 'First line\r\nSecond line \r\n');
    assert.equal(form.value(field), 'First line\nSecond line \n', 'Windows paste preserves line boundaries and trailing whitespace');
    form.change(field, '');
    assert.equal(form.value(field), '', 'A field can be completely cleared');
  }
});

test('typing and editing one bundle never modifies other selected bundles', () => {
  const original = [bundle(1, {inputs: ['Existing input'], outputs: ['Existing output']}), bundle(2)];
  const form = editorHarness(BundlesEditor, original);
  form.type(2, 'Second bundle input ');
  form.type(3, 'فيديو قصير\n');
  form.change(2, 'Second revised bundle input  ');
  assert.deepEqual(form.selected[0], original[0]);
  assert.deepEqual(form.selected[1].inputs, ['Second revised bundle input  ']);
  assert.deepEqual(form.selected[1].outputs, ['فيديو قصير', '']);
  assert.deepEqual(original[1].inputs, [], 'Controlled editing must not mutate the previous state');
});

test('custom add-on inputs and outputs preserve spaces and new lines independently', () => {
  const original = [{...bundle(1), id: 'addon-1', catalogId: null, appliesTo: ''}, {...bundle(2), id: 'addon-2', catalogId: null, appliesTo: ''}];
  const form = editorHarness(AddonsEditor, original, {bundleSelected: true});
  for (const field of [0, 1, 2, 3]) {
    form.type(field, `Add-on ${field + 1} تفاصيل إضافية \n\n`);
    assert.equal(form.value(field), `Add-on ${field + 1} تفاصيل إضافية \n\n`);
  }
  assert.deepEqual(original.map(item => item.inputs), [[], []]);
});

test('reference link drafts allow incremental entry of multiple links and a trailing newline', () => {
  let lines = [];
  let expected = '';
  const text = 'https://example.com/first\n\nhttps://example.com/second\n';
  for (const char of text) {
    expected += char;
    lines = draftDetailLines(lines.join('\n') + char);
    assert.equal(lines.join('\n'), expected);
  }
});

test('submission removes only empty lines and edge whitespace without mutating live drafts', () => {
  const draft = {
    documentType: 'media_guide', clientId: 1, workDate: '2026-12-24',
    bundles: [bundle(1, {inputs: ['  Photographer and camera  ', '', '   ', 'تصوير  منتجات'], outputs: [' 10 edited photos ', '']}), bundle(2, {inputs: ['Second bundle'], outputs: ['', '4 short videos  ']})],
    addons: [{...bundle(3), id: 'addon', catalogId: null, appliesTo: '', inputs: [' Extra light ', '', ''], outputs: ['فيديو إضافي ', '']}],
    contentReferences: [' https://example.com/first ', '', '   ', 'https://example.com/second'],
    accountNote: 'Keep  internal spaces\nand notes.', contentNote: 'Creative direction', callTime: '', options: [], productionNote: '', operationNote: '',
  };
  const before = structuredClone(draft);
  const payload = JSON.parse(JSON.stringify({action: 'create', data: prepareWorkOrderDraft(draft)}));
  assert.deepEqual(payload.data.bundles.map(item => [item.inputs, item.outputs]), [
    [['Photographer and camera', 'تصوير  منتجات'], ['10 edited photos']],
    [['Second bundle'], ['4 short videos']],
  ]);
  assert.deepEqual(payload.data.addons[0].inputs, ['Extra light']);
  assert.deepEqual(payload.data.addons[0].outputs, ['فيديو إضافي']);
  assert.deepEqual(payload.data.contentReferences, ['https://example.com/first', 'https://example.com/second']);
  assert.equal(payload.data.accountNote, draft.accountNote);
  assert.deepEqual(draft, before, 'Saving or a failed request must not change what the user is editing');
  assert.deepEqual(prepareWorkOrderDraft(payload.data), payload.data, 'Repeated saves are stable');
  assert.deepEqual(JSON.parse(JSON.stringify({action: 'managerEdit', id: 1, data: prepareWorkOrderDraft(draft)})).data, payload.data);
});
