import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {TaskWorkspace} from './app/components/TasksPanel'; export {taskWorkflowRole} from './app/lib/tasks';", resolveDir: process.cwd()},
  outfile: 'work/task-employee-filter-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'employee-filter-hooks', setup(builder) {
    builder.onResolve({filter: /^react$/}, () => ({path: 'hooks', namespace: 'employee-filter-fixture'}));
    builder.onResolve({filter: /\.module\.css$/}, () => ({path: 'styles', namespace: 'employee-filter-fixture'}));
    builder.onResolve({filter: /\/database$/}, () => ({path: 'database', namespace: 'employee-filter-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'employee-filter-fixture'}, ({path}) => ({contents:
      path === 'styles' ? 'export default {};' : path === 'database' ? 'export const database = new Proxy({}, {get(){throw new Error("Employee filter tests must never access a database");}});' : `
        export const useState = initial => globalThis.employeeFilterHooks.useState(initial);
        export const useMemo = callback => callback();
        export const useRef = initial => ({current: initial});
        export const useEffect = () => {}; export const useLayoutEffect = () => {};
        export const useId = () => 'employee-filter';`
    }));
  }}],
});
const {TaskWorkspace, taskWorkflowRole} = await import('../work/task-employee-filter-test.mjs');

const people = [
  {id: 1, displayName: 'Administrator', roleLabel: 'Administrator'},
  {id: 2, displayName: 'Account Manager', roleLabel: 'Account Manager'},
  {id: 3, displayName: 'Alia Designer', roleLabel: 'Graphic Designer'},
  {id: 4, displayName: 'Basma Designer', roleLabel: 'Graphic Designer'},
  {id: 5, displayName: 'Former Employee', roleLabel: 'Graphic Designer'},
].map(person => ({...person, username: `fixture-${person.id}`, employeeId: person.id, employeeTitle: person.roleLabel}));

function task(id, {creator = 2, assigned = [3], created = `2027-01-02 ${String(id - 93).padStart(2, '0')}:00:00`, status = 'assigned', plan = false, creatorApproval = ''} = {}) {
  const primary = people.find(person => person.id === assigned[0]);
  return {
    id, title: `Fixture task ${id}`, details: 'Employee filter fixture', brief: '', notes: '', gridNotes: '', references: [],
    gridCells: [], gridPostNotes: [], submissions: [], submissionMethod: 'link', submissionNotes: '', submittedByName: '',
    startAt: '2027-01-02T11:00', deadlineAt: '2027-01-03T19:00',
    assignedUserId: primary.id, assignedUserName: primary.displayName, assignedUserRole: primary.roleLabel,
    assignedUsers: assigned.map(id => people.find(person => person.id === id)),
    createdByUserId: creator, createdByName: creator === 2 ? 'Account Manager' : 'Other sender', createdByRole: 'Account Manager',
    status, submissionUrl: '', submittedAt: status === 'submitted' ? '2027-01-02T12:00' : '',
    lateMinutes: 0, liveLateMinutes: 0, createdAt: created, updatedAt: created,
    planTask: plan, planSlot: plan ? '10/2027/1/1' : '', creatorApproval,
  };
}
const tasks = [
  task(101),
  task(102, {assigned: [4, 3], plan: true}),
  task(103, {creator: 1, assigned: [4], status: 'submitted'}),
  task(104, {status: 'review'}),
  task(105, {creator: 1, plan: true, status: 'review', creatorApproval: 'approved'}),
  task(106, {created: '2027-01-01 11:00:00', status: 'submitted'}),
  task(107, {created: '2026-12-31 11:00:00', plan: true}),
  task(108, {assigned: [5]}),
  task(109, {creator: 9, assigned: [4]}),
  task(110, {creator: 9, assigned: [2]}),
  task(111, {assigned: [2, 3]}),
];

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  return node?.props ? [node, ...elements(node.props.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (node == null || typeof node === 'boolean') return '';
  return typeof node === 'object' ? text(node.props?.children) : String(node);
}
const ids = nodes => nodes.filter(node => node.type === 'article' && /^task-\d+$/.test(node.props.id || '')).map(node => Number(node.props.id.slice(5)));

function harness(role = 'administrator', {monthly = false, combined = true, source = tasks} = {}) {
  const userId = role === 'administrator' ? 1 : role === 'account_manager' ? 2 : 3;
  const authorized = role === 'administrator' || role === 'operation_manager'
    ? source : source.filter(task => task.createdByUserId === userId || task.assignedUsers.some(person => person.id === userId));
  const initialState = {
    tasks: structuredClone(authorized), assignees: people.filter(person => person.id !== 5), userId, role,
    canCreate: role !== 'member', canViewDaily: role === 'administrator' || role === 'operation_manager', currentDate: '2027-01-02',
  };
  const slots = [], queue = [];
  let cursor = 0, loadingAfterState = false, stateIndex;
  const hooks = {useState(initial) {
    const index = cursor++;
    if (!(index in slots)) {
      let value = typeof initial === 'function' ? initial() : initial;
      if (value && Array.isArray(value.tasks) && value.userId === 0) {
        value = initialState; loadingAfterState = true; stateIndex = index;
      } else if (loadingAfterState) {value = false; loadingAfterState = false;}
      slots[index] = value;
    }
    return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
  }};
  const flush = () => {while (queue.length) queue.shift()();};
  const nodes = () => {flush(); cursor = 0; globalThis.employeeFilterHooks = hooks; return elements(TaskWorkspace({month: monthly ? '2027-01' : '', combined, listView: !monthly, showToast() {}}));};
  const employee = () => nodes().find(node => node.props.ariaLabel === 'Filter tasks by employee');
  const field = caption => {
    const all = nodes();
    const direct = all.find(node => (['select', 'input'].includes(node.type) && node.props['aria-label'] === caption) || (node.props.options && (node.props.ariaLabel || node.props.label) === caption));
    if (direct) return direct;
    const label = all.find(node => node.type === 'label' && text(Array.isArray(node.props.children) ? node.props.children[0] : node.props.children).trim() === caption);
    const found = elements(label).find(node => ['select', 'input'].includes(node.type));
    assert.ok(found, `Field ${caption} exists`);
    return found;
  };
  const change = (caption, value) => {
    const control = field(caption), target = {value: String(value)}, event = {target, currentTarget: target};
    control.props.onChange(control.props.options ? (Array.isArray(value) ? value : value === 'all' ? [] : [String(value)]) : event);
    target.value = control.props.value;
    event.currentTarget = null;
    flush();
  };
  const click = caption => {
    const control = nodes().find(node => node.type === 'button' && text(node.props.children?.[0] ?? node.props.children).trim() === caption);
    assert.ok(control, `Button ${caption} exists`);
    control.props.onClick(); flush();
  };
  const count = () => {
    const counter = nodes().find(node => node.type === 'span' && /^\d+ tasks shown/.test(text(node)));
    assert.ok(counter, 'Visible task count exists');
    return Number(text(counter).match(/^\d+/)[0]);
  };
  nodes();
  return {nodes, employee, field, change, click, count, ids: () => ids(nodes()), refresh() {slots[stateIndex] = structuredClone(slots[stateIndex]);}};
}

test('administrator and Sub Admin sessions normalize to the same authorized task role', () => {
  for (const roleLabel of ['Administrator', 'Sub Admin']) assert.equal(taskWorkflowRole({isAdmin: true, roleLabel}), 'administrator');
  assert.equal(taskWorkflowRole({isAdmin: false, roleLabel: 'Account Manager'}), 'account_manager');
  assert.equal(taskWorkflowRole({isAdmin: false, roleLabel: 'Graphic Designer'}), 'member');
});

test('employee filter is visible for administrators and account managers only', () => {
  for (const role of ['administrator', 'account_manager']) assert.ok(harness(role).employee(), role);
  for (const role of ['member', 'operation_manager']) assert.equal(harness(role).employee(), undefined, role);
});

test('one employee choice matches primary and additional assignees in regular and monthly tasks', () => {
  const view = harness();
  assert.deepEqual(view.employee().props.value, []);
  const employeeOptions = view.employee().props.options;
  assert.equal(new Set(employeeOptions.map(node => node.value)).size, employeeOptions.length, 'Directory and task participants must not duplicate employee options');
  assert.deepEqual(employeeOptions.map(option => option.label), ['Account Manager', 'Administrator', 'Alia Designer', 'Basma Designer', 'Former Employee']);
  assert.deepEqual(view.ids(), [101, 102, 103, 104, 105, 108, 109, 110, 111]);
  view.change('Filter tasks by employee', '3');
  assert.deepEqual(view.employee().props.value, ['3']);
  assert.deepEqual(view.ids(), [101, 102, 104, 105, 111]);
  assert.equal(view.count(), 5);
  assert.equal(view.field('Assignment day').props.value, '2027-01-02', 'Employee filtering preserves today as the default');
  view.refresh();
  assert.deepEqual(view.employee().props.value, ['3'], 'A refreshed API result must preserve the selection');
  assert.deepEqual(view.ids(), [101, 102, 104, 105, 111]);
  view.change('Filter tasks by employee', '4');
  assert.deepEqual(view.ids(), [102, 103, 109]);
  view.change('Filter tasks by employee', 'all');
  assert.equal(view.count(), 9);
});

test('employee filter composes with assignment dates, status, type and order with accurate counts', () => {
  const view = harness();
  view.change('Filter tasks by employee', '3');
  view.change('Task status', 'assigned');
  assert.deepEqual(view.ids(), [101, 102, 111]);
  assert.equal(view.count(), 3);
  view.change('Task type', 'plans');
  assert.deepEqual(view.ids(), [102]);
  assert.equal(view.count(), 1);
  view.change('Task type', 'all');
  view.change('Task status', 'all');
  view.change('Order', 'desc');
  assert.deepEqual(view.ids(), [111, 105, 104, 102, 101]);
  view.change('Assignment day', '');
  assert.deepEqual(view.ids(), [111, 105, 104, 102, 101, 106]);
  view.change('Assignment month', '2026-12');
  assert.deepEqual(view.ids(), [107]);
  assert.equal(view.count(), 1);
  view.change('Task type', 'regular');
  assert.deepEqual(view.ids(), []);
  assert.equal(view.count(), 0);
});

test('account-manager employee filtering stays inside their authorized assignments and ownership scope', () => {
  const view = harness('account_manager');
  view.change('Filter tasks by employee', '3');
  assert.deepEqual(view.ids(), [101, 102, 104, 111]);
  view.click('All accessible');
  assert.deepEqual(view.ids(), [101, 102, 104, 111], 'Filtering cannot reveal the other manager’s inaccessible tasks');
  view.click('Assigned to me');
  assert.deepEqual(view.ids(), [111], 'Both current ownership and the selected employee must match');
  assert.equal(view.count(), 1);
  view.change('Filter tasks by employee', 'all');
  assert.deepEqual(view.ids(), [110, 111]);
  view.click('Assigned by me');
  assert.deepEqual(view.ids(), [101, 102, 104, 108, 111]);
});

test('historical employees remain filterable when no longer in the assignable employee directory', () => {
  const view = harness();
  const option = view.employee().props.options.find(option => option.value === '5');
  assert.ok(option, 'Existing authorized tasks supply historical employee names');
  view.change('Filter tasks by employee', '5');
  assert.deepEqual(view.ids(), [108]);
  assert.equal(view.count(), 1);
});

test('monthly workspace employee filter composes with task kind and review stage', () => {
  const view = harness('administrator', {monthly: true, source: tasks.filter(task => !task.createdAt.startsWith('2026-12'))});
  view.change('Filter tasks by employee', '3');
  assert.deepEqual(view.ids(), [111, 105, 104, 102, 101, 106]);
  assert.equal(view.count(), 6);
  view.change('Task type', 'plans');
  assert.deepEqual(view.ids(), [105, 102]);
  view.change('Task status', 'review');
  assert.deepEqual(view.ids(), [105]);
  assert.equal(view.count(), 1);
  view.change('Task type', 'all');
  assert.deepEqual(view.ids(), [105, 104]);
});

test('top metrics and ownership counts follow the selected employee without changing task data', () => {
  const before = structuredClone(tasks);
  const view = harness();
  const metric = caption => {
    const card = view.nodes().find(node => node.type === 'article' && elements(node).some(child => child.type === 'small' && text(child) === caption));
    assert.ok(card, `Metric ${caption} exists`);
    return Number(elements(card).find(node => node.type === 'strong').props.children);
  };
  const ownershipCount = caption => {
    const button = view.nodes().find(node => node.type === 'button' && text(node.props.children?.[0]).trim() === caption);
    assert.ok(button, `Ownership scope ${caption} exists`);
    return Number(elements(button).find(node => node.type === 'span').props.children);
  };
  assert.equal(metric('OPEN IN THIS LIST'), 6);
  view.change('Filter tasks by employee', '3');
  assert.equal(metric('OPEN IN THIS LIST'), 3);
  assert.equal(ownershipCount('All accessible'), 5);
  assert.equal(ownershipCount('Assigned by me'), 1);
  assert.equal(ownershipCount('Assigned to me'), 0);
  view.change('Filter tasks by employee', '4');
  assert.equal(metric('OPEN IN THIS LIST'), 2);
  assert.equal(ownershipCount('All accessible'), 3);
  assert.deepEqual(tasks, before, 'View filtering must not rewrite assignments or task state');
});

test('monthly plan calendar receives only the selected employee’s authorized tasks', () => {
  const view = harness('administrator', {monthly: true, combined: false, source: tasks.filter(task => task.planTask && !task.createdAt.startsWith('2026-12'))});
  const calendar = () => view.nodes().find(node => typeof node.type === 'function' && node.props.month === '2027-01' && Array.isArray(node.props.tasks));
  assert.ok(calendar(), 'Monthly calendar exists');
  view.change('Filter tasks by employee', '4');
  assert.deepEqual(calendar().props.tasks.map(task => task.id), [102]);
  assert.deepEqual(view.ids(), [102]);
  view.change('Filter tasks by employee', '3');
  assert.deepEqual(calendar().props.tasks.map(task => task.id), [102, 105]);
});


test('multiple employees, statuses and types use OR within a filter and AND across filters without duplicate tasks',()=>{
  const view=harness();
  view.change('Filter tasks by employee',['3','4']);
  assert.deepEqual(view.ids(),[101,102,103,104,105,109,111]);
  assert.equal(view.count(),7,'A shared task appears once');
  view.change('Task status',['assigned','submitted']);
  assert.deepEqual(view.ids(),[101,102,103,109,111]);
  view.change('Task type',['regular','plans']);
  assert.equal(view.count(),5);
  view.refresh();
  assert.deepEqual(view.employee().props.value,['3','4']);
  assert.equal(view.count(),5);
  view.change('Filter tasks by employee',[]);
  view.change('Task status',[]);
  view.change('Task type',[]);
  assert.equal(view.count(),9);
});

test('multiple employees in AM view cannot bypass ownership or expose other managers tasks',()=>{
  const view=harness('account_manager');
  view.change('Filter tasks by employee',['3','4']);
  assert.deepEqual(view.ids(),[101,102,104,111]);
  view.change('Task status',['assigned','review']);
  view.click('Assigned to me');
  assert.deepEqual(view.ids(),[111]);
});
