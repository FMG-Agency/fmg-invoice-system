import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {TaskWorkspace} from './app/components/TasksPanel';", resolveDir: process.cwd()},
  outfile: 'work/task-assignee-selection-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'task-selection-hooks', setup(builder) {
    builder.onResolve({filter: /^react$/}, () => ({path: 'hooks', namespace: 'task-selection-fixture'}));
    builder.onResolve({filter: /\.module\.css$/}, () => ({path: 'styles', namespace: 'task-selection-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'task-selection-fixture'}, ({path}) => ({contents: path === 'styles'
      ? 'export default {};'
      : `export const useState = initial => globalThis.taskSelectionHooks.useState(initial);
         export const useMemo = callback => callback();
         export const useRef = initial => ({current:initial});
         export const useEffect = () => {}; export const useLayoutEffect = () => {};
         export const useId = () => 'fixture';`}));
  }}],
});
const {TaskWorkspace} = await import('../work/task-assignee-selection-test.mjs');

const person = (id, displayName) => ({id, displayName, username: displayName, roleLabel: id === 1 ? 'Administrator' : 'Designer', employeeTitle: 'Designer'});
const assignees = [person(1, 'Administrator'), person(2, 'Designer One'), person(3, 'Designer Two'), person(4, 'Designer Three')];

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

// WorkspacePane's native capture listener can schedule a parent update before
// React's change handler. Queue state updaters, then restore the controlled DOM
// value before flushing them. The real TaskWorkspace callbacks must capture the
// chosen value during the event instead of reading that mutable element later.
function harness(monthly = false) {
  const slots = [];
  let cursor = 0;
  let loadingAfterState = false;
  const queue = [];
  const hooks = {useState(initial) {
    const index = cursor++;
    if (!(index in slots)) {
      let value = typeof initial === 'function' ? initial() : initial;
      if (value && Array.isArray(value.tasks) && value.userId === 0) {
        value = {tasks: [], assignees, userId: 1, role: 'administrator', canCreate: true, canViewDaily: true, currentDate: '2027-01-02'};
        loadingAfterState = true;
      } else if (loadingAfterState) {
        value = false;
        loadingAfterState = false;
      }
      slots[index] = value;
    }
    return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
  }};
  const props = {month: '', listView: true, showToast() {}, ...(monthly ? {plan: {
    clientId: 10, year: 2027, month: 1, part: 1, title: 'January plan', designerId: 0,
    startAt: '2027-01-02T11:00', deadlineAt: '2027-01-03T19:00', close() {}, async save() {},
  }} : {})};
  const render = () => {cursor = 0; globalThis.taskSelectionHooks = hooks; return TaskWorkspace(props);};
  const flush = () => {while (queue.length) queue.shift()();};
  const nodes = () => elements(render());
  const button = caption => {
    const found = nodes().find(node => node.type === 'button' && text(node).trim() === caption);
    assert.ok(found, `Button ${caption} exists`);
    return found;
  };
  const select = caption => {
    const label = nodes().find(node => node.type === 'label' && text(node.props.children?.[0]).trim() === caption);
    assert.ok(label, `Label ${caption} exists`);
    const found = elements(label).find(node => node.type === 'select');
    assert.ok(found, `Select ${caption} exists`);
    return found;
  };
  const click = caption => {button(caption).props.onClick(); flush();};
  const change = (caption, value) => {
    const field = select(caption);
    const target = {value: String(value)};
    const event = {target, currentTarget: target};
    field.props.onChange(event);
    target.value = String(field.props.value);
    event.currentTarget = null;
    flush();
  };
  render();
  if (!monthly) click('Assign a task');
  return {select, button, click, change, nodes, flush};
}

for (const monthly of [false, true]) {
  const kind = monthly ? 'monthly plan' : 'regular task';
  test(`${kind}: first employee choice and subsequent changes survive deferred state updates`, () => {
    const form = harness(monthly);
    assert.equal(form.select('Assign to').props.value, '');
    assert.equal(form.button('Assign & notify').props.disabled, true);
    for (const id of [2, 3, 1, 4]) {
      form.change('Assign to', id);
      assert.equal(form.select('Assign to').props.value, id, `One change event must select employee ${id}`);
      assert.equal(form.button('Assign & notify').props.disabled, false);
    }
  });

  test(`${kind}: additional employee choice is captured before its element is restored`, () => {
    const form = harness(monthly);
    form.click('Assign another employee');
    assert.equal(form.select('Additional employee 1').props.value, '');
    for (const id of [3, 4, 2]) {
      form.change('Additional employee 1', id);
      assert.equal(form.select('Additional employee 1').props.value, id);
      assert.equal(form.select('Assign to').props.value, '', 'Choosing another employee must not silently choose the main employee');
    }
  });

  test(`${kind}: each grid content type keeps its first selection independently`, () => {
    const form = harness(monthly);
    const gridToggle = form.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox');
    assert.ok(gridToggle, 'Instagram grid toggle exists');
    gridToggle.props.onChange({target: {checked: true}});
    form.flush();
    const cells = () => form.nodes().filter(node => node.type === 'select' && /^Post \d+ content type$/.test(node.props['aria-label'] || ''));
    assert.equal(cells().length, 9);
    const expected = Array(9).fill('design');
    for (const index of [0, 8, 4]) {
      for (const value of ['video', 'carousel', 'design']) {
        const field = cells()[index];
        const target = {value};
        const event = {target, currentTarget: target};
        field.props.onChange(event);
        target.value = field.props.value;
        event.currentTarget = null;
        form.flush();
        expected[index] = value;
        assert.deepEqual(cells().map(cell => cell.props.value), expected, 'Only the selected post changes after a single event');
      }
    }
  });
}

test('new regular task keeps blank default after cancelling a previous selection', () => {
  const form = harness();
  form.change('Assign to', 2);
  form.click('Cancel');
  form.click('Assign a task');
  assert.equal(form.select('Assign to').props.value, '');
  assert.equal(form.button('Assign & notify').props.disabled, true);
});
