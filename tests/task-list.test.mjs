import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

let defaultTaskListScope, personalTask, selectTaskList;
before(async () => {
  const result = await build({ entryPoints: ['app/lib/task-list.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
  ({ defaultTaskListScope, personalTask, selectTaskList } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`));
});

const assignee = (id) => ({ id, displayName: `Employee ${id}`, roleLabel: 'Designer' });
const delivery = (userId, changes = {}) => ({ userId, userName: `Employee ${userId}`, part: 'Design', method: 'flash_drive', url: '', notes: 'Delivered', submittedAt: '2027-01-02T16:00:00', lateMinutes: 15, ...changes });
const task = (id, changes = {}) => ({
  id, title: `Task ${id}`, details: 'Task brief', brief: '', notes: '', gridNotes: '', references: [], gridCells: [], gridPostNotes: [],
  timing: { mode: 'manual', presetId: null, presetName: '', durationMinutes: null },
  assignedUserId: 10, assignedUserName: 'Employee 10', assignedUserRole: 'Designer', assignedUsers: [assignee(10), assignee(11)],
  createdByUserId: 1, createdByName: 'Account Manager', createdByRole: 'Account Manager',
  createdAt: '2027-01-02 11:00:00', updatedAt: '2027-01-02 11:00:00', startAt: '2027-01-02T11:00:00', deadlineAt: '2027-01-03T11:00:00',
  status: 'assigned', reviewRequired: true, creatorApproval: '', adminApproval: '', submissions: [],
  submissionMethod: '', submissionNotes: '', submissionUrl: '', submittedByName: '', submittedAt: '', lateMinutes: 0, liveLateMinutes: 20,
  ...changes,
});
const options = (changes = {}) => ({ userId: 10, scope: 'mine', status: 'all', kind: 'all', order: 'asc', ...changes });
const ids = (tasks) => tasks.map((item) => item.id);
const deepFreeze = (object) => {
  Object.freeze(object);
  for (const value of Object.values(object)) if (value && typeof value === 'object' && !Object.isFrozen(value)) deepFreeze(value);
  return object;
};

test('default ownership is assigned tasks for employees, created tasks for AMs, all for administrators and operations', () => {
  assert.equal(defaultTaskListScope('member'), 'mine');
  assert.equal(defaultTaskListScope('account_manager'), 'created');
  assert.equal(defaultTaskListScope('administrator'), 'all');
  assert.equal(defaultTaskListScope('operation_manager'), 'all');
});

test('employee list includes every assigned task across months and years, oldest creation first', () => {
  const tasks = [task(3), task(1, { createdAt: '2025-12-31 23:59:59' }), task(2, { createdAt: '2026-12-15T13:00:00' }), task(4, { assignedUsers: [assignee(12)] })];
  assert.deepEqual(ids(selectTaskList(tasks, options())), [1, 2, 3]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ order: 'desc' }))), [3, 2, 1]);
});

test('AM created scope remains strict for every status, including tasks assigned to the AM by somebody else', () => {
  const statuses = ['assigned', 'review', 'submitted'];
  const own = statuses.map((status, index) => task(index + 1, { status, createdByUserId: 1, assignedUsers: [assignee(10)] }));
  const others = own.map((item) => ({ ...item, id: item.id + 10, createdByUserId: 2, assignedUsers: [assignee(1)] }));
  const tasks = [...others, ...own];
  assert.deepEqual(ids(selectTaskList(tasks, options({ userId: 1, scope: 'created' }))), [1, 2, 3]);
  for (const status of ['all', 'assigned', 'review', 'submitted', 'account_review', 'admin_review']) {
    assert.ok(selectTaskList(tasks, options({ userId: 1, scope: 'created', status })).every((item) => item.createdByUserId === 1));
  }
});

test('aggregate status filters distinguish both approval stages and are independent of ownership', () => {
  const tasks = [task(1), task(2, { status: 'review' }), task(3, { status: 'review', creatorApproval: 'Manager approved' }), task(4, { status: 'submitted', creatorApproval: 'Manager approved', adminApproval: 'Admin approved' })];
  const expected = { all: [1, 2, 3, 4], assigned: [1], review: [2, 3], submitted: [4], account_review: [2], admin_review: [3] };
  for (const scope of ['all', 'created']) for (const [status, value] of Object.entries(expected)) {
    assert.deepEqual(ids(selectTaskList(tasks, options({ userId: 1, scope, status }))), value, `${scope}/${status}`);
  }
});

test('a delivered personal part leaves the teammate in progress while mine review uses the delivery timestamps', () => {
  const original = task(1, { submissions: [delivery(10)] });
  const mine = personalTask(original, 10);
  assert.equal(mine.status, 'review');
  assert.equal(mine.submittedAt, '2027-01-02T16:00:00');
  assert.equal(mine.lateMinutes, 15);
  assert.equal(mine.liveLateMinutes, 15);
  assert.equal(personalTask(original, 11), original);
  assert.deepEqual(ids(selectTaskList([original], options({ status: 'assigned' }))), []);
  assert.deepEqual(ids(selectTaskList([original], options({ status: 'review' }))), [1]);
  assert.deepEqual(ids(selectTaskList([original], options({ status: 'account_review' }))), [1]);
  assert.deepEqual(ids(selectTaskList([original], options({ userId: 11, status: 'assigned' }))), [1]);
  assert.deepEqual(ids(selectTaskList([original], options({ scope: 'created', userId: 1, status: 'assigned' }))), [1]);
  assert.equal(selectTaskList([original], options({ status: 'review' }))[0], original, 'Filtered output keeps aggregate task intact for action controls');
});

test('personal submitted and approval-stage filters keep unrelated assignments out', () => {
  const tasks = [
    task(1, { reviewRequired: false, submissions: [delivery(10)] }),
    task(2, { status: 'submitted', submissions: [delivery(10)], creatorApproval: 'Manager approved', adminApproval: 'Admin approved' }),
    task(3, { status: 'review', creatorApproval: 'Manager approved', submissions: [delivery(10)] }),
    task(4, { status: 'submitted', assignedUsers: [assignee(11)], submissions: [delivery(11)] }),
  ];
  assert.deepEqual(ids(selectTaskList(tasks, options({ status: 'submitted' }))), [1, 2]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ status: 'review' }))), [3]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ status: 'admin_review' }))), [3]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ status: 'account_review' }))), []);
  assert.equal(personalTask(tasks[1], 10).status, 'submitted');
});

test('regular and plan filters compose with ownership and status without hiding historical tasks', () => {
  const tasks = [task(1, { planTask: true, createdAt: '2025-01-01 00:00:00' }), task(2, { planTask: false }), task(3, { planTask: true, createdByUserId: 2 }), task(4, { status: 'review', planTask: true })];
  assert.deepEqual(ids(selectTaskList(tasks, options({ scope: 'created', userId: 1, kind: 'plans' }))), [1, 4]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ kind: 'regular' }))), [2]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ kind: 'plans', status: 'review' }))), [4]);
});

test('mixed SQLite and ISO timestamps sort chronologically rather than by separator', () => {
  const tasks = [task(1, { createdAt: '2027-01-02 20:00:00' }), task(2, { createdAt: '2027-01-02T09:00:00' }), task(3, { createdAt: '2027-01-02T12:00:00.250Z' }), task(4, { createdAt: '2027-01-02 12:00:00' })];
  assert.deepEqual(ids(selectTaskList(tasks, options())), [2, 4, 3, 1]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ order: 'desc' }))), [1, 3, 4, 2]);
});

test('equal timestamps use task id as a deterministic tie-breaker in either direction', () => {
  const tasks = [task(8, { createdAt: '2027-01-02T11:00:00Z' }), task(5), task(7, { createdAt: '2027-01-02T13:00:00+02:00' }), task(6, { createdAt: '2027-01-02T11:00:00.000' })];
  assert.deepEqual(ids(selectTaskList(tasks, options())), [5, 6, 7, 8]);
  assert.deepEqual(ids(selectTaskList(tasks, options({ order: 'desc' }))), [8, 7, 6, 5]);
});

test('selection and personal status do not mutate frozen tasks, deliveries, or their original array', () => {
  const tasks = deepFreeze([task(2, { submissions: [delivery(10)] }), task(1)]);
  const snapshot = JSON.stringify(tasks);
  const selected = selectTaskList(tasks, options());
  assert.notEqual(selected, tasks);
  assert.deepEqual(ids(selected), [1, 2]);
  assert.deepEqual(ids(tasks), [2, 1]);
  assert.notEqual(personalTask(tasks[0], 10), tasks[0]);
  assert.equal(JSON.stringify(tasks), snapshot);
});

test('empty and malformed legacy creation timestamps have deterministic ordering without dropping tasks', () => {
  const tasks = [task(3), task(2, { createdAt: 'unknown' }), task(1, { createdAt: '' })];
  assert.deepEqual(ids(selectTaskList(tasks, options())), [1, 2, 3]);
  assert.deepEqual(selectTaskList([], options()), []);
});
