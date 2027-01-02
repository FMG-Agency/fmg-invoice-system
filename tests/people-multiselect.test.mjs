import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {AttendancePanel} from './app/components/HrPanels'; export {RequestsPanel} from './app/components/RequestsPanel'; export {TrashPanel} from './app/components/TrashPanel'; export {NotificationCenter} from './app/components/NotificationCenter';", resolveDir: process.cwd()},
  outfile: 'work/people-multiselect-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'people-multiselect-hooks', setup(builder) {
    builder.onResolve({filter: /^react$|\.module\.css$|^\.\/(MultiSelectFilter|RequestLimitsPanel)$/}, ({path}) => ({path, namespace: 'people-multiselect-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'people-multiselect-fixture'}, ({path}) => ({contents:
      path.endsWith('.css') ? 'export default {};' : path !== 'react' ? `export const ${path.slice(2)} = () => null;` : `
        export const Fragment = Symbol.for('react.fragment');
        export const useState = initial => globalThis.peopleMultiselectHooks.useState(initial);
        export const useRef = initial => globalThis.peopleMultiselectHooks.useRef(initial);
        export const useEffect = () => {};
        export const useMemo = callback => callback();
        export const useCallback = callback => callback;`
    }));
  }}],
});
const {AttendancePanel, RequestsPanel, TrashPanel, NotificationCenter} = await import('../work/people-multiselect-test.mjs');

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  return node?.props ? [node, ...elements(node.props.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (node == null || typeof node === 'boolean') return '';
  return typeof node === 'object' ? text(node.props?.children) : String(node);
}
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise the actual panel state and predicates through the shared filter
// contract. The shared control's checkbox/popover behavior has its own tests.
function harness(Component, props, initialSlots = {}) {
  const slots = [], queue = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = index in initialSlots ? initialSlots[index] : typeof initial === 'function' ? initial() : initial;
      return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
    },
    useRef(initial) {const index = cursor++; if (!(index in slots)) slots[index] = {current: initial}; return slots[index];},
  };
  const flush = () => {while (queue.length) queue.shift()();};
  const nodes = () => {flush(); cursor = 0; globalThis.peopleMultiselectHooks = hooks; return elements(Component(props));};
  const filter = label => {
    const found = nodes().find(node => typeof node.type === 'function' && node.props.ariaLabel === label && Array.isArray(node.props.value));
    assert.ok(found, `Multi-select ${label} exists`);
    return found;
  };
  const choose = (label, values) => {filter(label).props.onChange(values); flush();};
  const button = caption => {
    const found = nodes().find(node => node.type === 'button' && (node.props['aria-label'] === caption || text(node).trim().startsWith(caption)));
    assert.ok(found, `Button ${caption} exists`);
    return found;
  };
  const click = caption => {const result = button(caption).props.onClick(); flush(); return result;};
  return {props, slots, nodes, filter, choose, button, click, flush};
}

const employees = [1, 2, 3].map(id => ({id, name: `Employee ${id}`, active: true, biometricCode: String(id)}));
function attendance(id, employeeId, status) {
  return {id, employeeId, employeeName: `Employee ${employeeId}`, biometricCode: String(employeeId), workDate: '2027-01-02', firstIn: '', lastOut: '', punches: [], status,
    lateMinutes: 0, earlyLeaveMinutes: 0, overtimeMinutes: 0, normalOvertimeMinutes: 0, earlyOvertimeMinutes: 0, totalMissionMinutes: 0,
    overtimePay: 0, fridayPay: 0, lateDeduction: 0, earlyLeaveDeduction: 0, leaveDeduction: 0};
}
const hrState = {
  month: '2027-01', employees, imports: [], adjustments: [],
  policy: {currency: 'EGP', policyVersion: 1, overtimeStartsAt: '19:15', overtimeApprovalAfter: '22:00', workdayStartsAt: '11:00'},
  attendance: [attendance(1, 1, 'present'), attendance(2, 1, 'absent'), attendance(3, 2, 'present'), attendance(4, 2, 'incomplete'), attendance(5, 3, 'absent')],
  payroll: [{employeeId: 1, employeeName: 'Employee 1', netSalary: 12000}],
};
function attendanceView() {
  const calls = [];
  const props = {isAdmin: true, state: structuredClone(hrState), busy: false, mutate: async body => calls.push(body), onMonthChange: async month => calls.push({month}), onStateChange() {}, showToast() {}};
  const view = harness(AttendancePanel, props);
  return {...view, calls, ids: () => view.nodes().filter(node => node.type === 'tr' && node.key != null).map(node => Number(node.key)), count: () => text(view.nodes().find(node => node.type === 'span' && text(node).endsWith('attendance records in this view')))};
}

test('attendance employee and status selections use OR within each field and AND between fields', () => {
  const view = attendanceView();
  assert.deepEqual(view.ids(), [1, 2, 3, 4, 5]);
  view.choose('Filter attendance by employee', ['1', '2']);
  assert.deepEqual(view.ids(), [1, 2, 3, 4]);
  view.choose('Filter attendance by status', ['present', 'incomplete']);
  assert.deepEqual(view.ids(), [1, 3, 4]);
  assert.equal(view.count(), '3 attendance records in this view');
  view.choose('Filter attendance by employee', ['2']);
  assert.deepEqual(view.ids(), [3, 4]);
  view.choose('Filter attendance by status', []);
  assert.deepEqual(view.ids(), [3, 4]);
  view.choose('Filter attendance by employee', []);
  assert.deepEqual(view.ids(), [1, 2, 3, 4, 5]);
  assert.deepEqual(view.calls, [], 'Filters do not save or recalculate payroll');
});

test('attendance choices survive refreshed data and preserve payroll, report context and single status editing', () => {
  const view = attendanceView();
  const original = structuredClone(view.props.state);
  view.choose('Filter attendance by employee', ['1', '2']);
  view.choose('Filter attendance by status', ['absent', 'incomplete']);
  view.props.state = structuredClone(original);
  assert.deepEqual(view.filter('Filter attendance by employee').props.value, ['1', '2']);
  assert.deepEqual(view.ids(), [2, 4]);
  const monthControl = view.nodes().find(node => node.type === 'input' && node.props.type === 'month');
  assert.equal(monthControl.props.value, '2027-01');
  view.click('Review');
  const statusField = view.nodes().find(node => node.type === 'select' && node.props.value === 'absent');
  assert.ok(statusField, 'Editing one attendance record retains its single status select');
  assert.equal(statusField.props.multiple, undefined);
  assert.deepEqual(view.props.state, original, 'Filtering must not change attendance pay or balances');
  assert.deepEqual(view.calls, []);
});

function employeeRequest(id, employeeId, status, dateFrom = '2027-01-02', dateTo = dateFrom, type = 'leave') {
  return {id, employeeId, employeeName: `Employee ${employeeId}`, requesterUserId: employeeId, requesterName: `Employee ${employeeId}`, assignedReviewerId: null, status, type, leaveKind: 'normal_leave', dateFrom, dateTo, details: `Request fixture ${id}`, durationMinutes: 0};
}
const requestState = {
  requests: [employeeRequest(1, 1, 'pending'), employeeRequest(2, 2, 'approved'), employeeRequest(3, 3, 'pending'), employeeRequest(4, 1, 'rejected', '2026-12-31', '2027-01-03'), employeeRequest(5, 2, 'pending', '2026-12-25', '2027-01-01', 'friday_exchange'), employeeRequest(6, 2, 'approved', '2026-11-06', '2027-03-01', 'friday_exchange'), employeeRequest(7, 1, 'pending', '2027-02-01', '2027-02-02', 'mission')],
  reviewers: [], isAdmin: true, userId: 10, employeeId: 1, employeeName: 'Employee 1', pendingCount: 4,
};
function requestView(state = requestState) {
  const view = harness(RequestsPanel, {showToast() {}}, {0: structuredClone(state), 2: false});
  return {...view, ids: () => view.nodes().filter(node => node.type === 'article' && node.props.className === 'request-card').map(node => Number(text(node).match(/Request #(\d+)/)[1])).sort((a, b) => a - b), month(value) {
    const label = view.nodes().find(node => node.type === 'label' && text(node.props.children?.[0]) === 'Month');
    elements(label).find(node => node.type === 'input').props.onChange({target: {value}});
    view.flush();
  }};
}

test('request employee multiselect combines with current month and workflow/ownership tabs', () => {
  const view = requestView();
  view.choose('Filter requests by employee', ['1', '2']);
  assert.deepEqual(view.ids(), [1, 2, 4, 5, 6, 7]);
  view.month('2027-01');
  assert.deepEqual(view.ids(), [1, 2, 4, 5]);
  view.click('Pending');
  assert.deepEqual(view.ids(), [1, 5]);
  view.click('Decided');
  assert.deepEqual(view.ids(), [2, 4]);
  view.click('My requests');
  assert.deepEqual(view.ids(), [1, 4]);
  view.click('All');
  view.choose('Filter requests by employee', []);
  assert.deepEqual(view.ids(), [1, 2, 3, 4, 5]);
  view.month('2027-02');
  assert.deepEqual(view.ids(), [7], 'Friday exchange matches its actual two dates, not all intervening months');
});

test('request filters stay inside API visibility and do not turn reviewer assignment into a multi-select', () => {
  const view = requestView({...requestState, requests: requestState.requests.filter(request => request.employeeId === 1), employeeId: 1, isAdmin: false});
  assert.deepEqual(view.filter('Filter requests by employee').props.options, [{value: '1', label: 'Employee 1'}]);
  view.choose('Filter requests by employee', ['1', '2']);
  assert.deepEqual(view.ids(), [1, 4, 7]);
  const admin = requestView();
  const reviewerLabel = admin.nodes().find(node => node.type === 'label' && text(node.props.children?.[0]) === 'Share for viewing');
  const reviewer = elements(reviewerLabel).find(node => node.type === 'select');
  assert.ok(reviewer);
  assert.equal(reviewer.props.multiple, undefined);
  assert.equal(reviewer.props.value, '');
});

const trashItems = [
  {id: 1, kind: 'Invoices', title: 'Shared invoice'}, {id: 2, kind: 'Tasks', title: 'Shared task'}, {id: 3, kind: 'Work Orders', title: 'Different order'}, {id: 4, kind: 'Requests', title: 'Shared request'},
].map(item => ({...item, deletedBy: 'Administrator', deletedAt: '2027-01-02 09:00:00', expiresAt: '2027-01-09 09:00:00'}));

test('Trash categories combine with search and preserve category counts and all reset', () => {
  const view = harness(TrashPanel, {showToast() {}, onRestored() {}}, {0: structuredClone(trashItems), 3: false});
  const shown = () => view.nodes().filter(node => node.type === 'article').map(node => Number(node.key));
  view.choose('Trash categories', ['Invoices', 'Tasks']);
  assert.deepEqual(shown(), [1, 2]);
  assert.ok(view.filter('Trash categories').props.options.some(option => option.value === 'Requests' && option.label === 'Requests · 1'));
  view.nodes().find(node => node.type === 'input' && node.props['aria-label'] === 'Search Trash').props.onChange({target: {value: 'invoice'}});
  view.flush();
  assert.deepEqual(shown(), [1]);
  view.choose('Trash categories', []);
  assert.deepEqual(shown(), [1], 'Clearing categories keeps the independent search text');
});

function notification(id, type, targetView, read = false) {
  return {id, type, targetView, title: `Notice ${id}`, message: 'Fixture notification', read, createdAt: '2027-01-02 10:00:00', entityId: id};
}
const notifications = [notification(1, 'task_created', 'tasks'), notification(2, 'task_submitted', 'tasks', true), notification(3, 'document_created', 'invoice'), notification(4, 'work_order_created', 'work-order'), notification(5, 'employee_request_created', 'requests', true)];
function notificationView() {
  const state = {notifications: structuredClone(notifications), unreadCount: 3, pushConfigured: false, vapidPublicKey: ''};
  const view = harness(NotificationCenter, {showToast() {}, onNavigate() {}}, {0: state, 1: true});
  return {...view, ids: () => view.nodes().filter(node => node.props.className === 'notification-row').map(node => Number(node.key))};
}

test('notification categories show a union with accurate total/unread counts and original order', () => {
  const view = notificationView();
  view.choose('Filter notifications by category', ['tasks', 'documents']);
  assert.deepEqual(view.ids(), [1, 2, 3]);
  const heading = view.nodes().find(node => node.props.className === 'notification-results-heading');
  assert.equal(text(heading), 'Tasks + Doc · 3 recent2 unread');
  assert.ok(view.filter('Filter notifications by category').props.options.some(option => option.label === 'Tasks · 2 recent · 1 unread'));
  view.choose('Filter notifications by category', []);
  assert.deepEqual(view.ids(), [1, 2, 3, 4, 5]);
});

test('clearing filtered notifications still clears every category and resets the filter', async t => {
  const originalWindow = globalThis.window;
  globalThis.window = {confirm: () => true, matchMedia: () => ({matches: false})};
  t.after(() => {globalThis.window = originalWindow;});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {calls.push(JSON.parse(options.body)); return Response.json({notifications: [], unreadCount: 0, pushConfigured: false, vapidPublicKey: ''});});
  const view = notificationView();
  view.choose('Filter notifications by category', ['tasks', 'documents']);
  view.click('Clear notifications from all categories');
  await settle();
  assert.deepEqual(calls, [{action: 'clearAll'}]);
  assert.deepEqual(view.filter('Filter notifications by category').props.value, []);
  assert.deepEqual(view.ids(), []);
});
