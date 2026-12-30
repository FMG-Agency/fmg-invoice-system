import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['app/lib/workspace-tabs.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { initialWorkspaceTabs, openWorkspaceTab, selectWorkspaceTab, closeWorkspaceTab, backWorkspaceTab, restrictWorkspaceTabs } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));

const tab = (id, view, extra = {}) => ({ id, view, companyKey: 'fmg', editing: null, orderId: null, generation: 0, ...extra });
const document = (id, type = 'invoice', extra = {}) => ({ id, type, companyKey: 'fmg', generatedCode: `${type}-${id}`, notesExclusions: 'Existing editor snapshot', ...extra });

test('ordinary navigation activates the existing mounted page without replacing its descriptor', () => {
  const first = Object.freeze(tab('archive', 'data', { generation: 2 }));
  let state = openWorkspaceTab(initialWorkspaceTabs(), first);
  state = openWorkspaceTab(state, tab('tasks', 'tasks'));
  const previous = state;
  const next = openWorkspaceTab(state, tab('unused-new-id', 'data', { companyKey: 'digital_empire' }));
  assert.equal(next.activeId, first.id);
  assert.equal(next.tabs.length, 3);
  assert.strictEqual(next.tabs, previous.tabs);
  assert.strictEqual(next.tabs.find(item => item.id === first.id), first);
  assert.equal(next.tabs.find(item => item.id === first.id).generation, 2);
  assert.equal(previous.activeId, 'tasks');
});

test('new-tab navigation allows separate copies of ordinary pages and unsaved documents', () => {
  let state = openWorkspaceTab(initialWorkspaceTabs(), tab('tasks-one', 'tasks'));
  state = openWorkspaceTab(state, tab('tasks-two', 'tasks'), true);
  state = openWorkspaceTab(state, tab('draft-one', 'invoice'));
  state = openWorkspaceTab(state, tab('draft-two', 'invoice'), true);
  assert.deepEqual(state.tabs.map(item => item.id), ['home', 'tasks-one', 'tasks-two', 'draft-one', 'draft-two']);
  assert.equal(state.activeId, 'draft-two');
  assert.notStrictEqual(state.tabs[1], state.tabs[2]);
  assert.notStrictEqual(state.tabs[3], state.tabs[4]);
});

test('reopening a saved document preserves its existing editor snapshot even with force-new', () => {
  const draft = Object.freeze(document(21, 'invoice', { notesExclusions: 'Unsaved work must remain' }));
  const original = Object.freeze(tab('saved-invoice', 'invoice', { editing: draft, generation: 3 }));
  let state = openWorkspaceTab(initialWorkspaceTabs(), original);
  state = openWorkspaceTab(state, tab('archive', 'data'));
  for (const force of [false, true]) {
    const next = openWorkspaceTab(state, tab('new-candidate', 'invoice', { editing: document(21, 'invoice', { notesExclusions: 'Refetched server version' }) }), force);
    assert.equal(next.activeId, original.id);
    assert.equal(next.tabs.filter(item => item.view === 'invoice').length, 1);
    assert.strictEqual(next.tabs.find(item => item.id === original.id), original);
    assert.strictEqual(next.tabs.find(item => item.id === original.id).editing, draft);
    assert.equal(next.tabs.find(item => item.id === original.id).generation, 3);
  }
});

test('different saved documents and quotation editors remain independent', () => {
  const invoiceOne = tab('invoice-one', 'invoice', { editing: document(21) });
  const invoiceTwo = tab('invoice-two', 'invoice', { editing: document(22) });
  const quotation = tab('quotation-one', 'quotation', { editing: document(23, 'quotation') });
  let state = initialWorkspaceTabs();
  for (const candidate of [invoiceOne, invoiceTwo, quotation]) state = openWorkspaceTab(state, candidate);
  assert.equal(state.tabs.length, 4);
  assert.deepEqual(state.tabs.slice(1), [invoiceOne, invoiceTwo, quotation]);
  state = openWorkspaceTab(state, tab('unused', 'invoice', { editing: document(21) }));
  assert.equal(state.activeId, 'invoice-one');
  assert.strictEqual(state.tabs.find(item => item.id === 'invoice-two').editing, invoiceTwo.editing);
});

test('new-document tabs are isolated by company and document type', () => {
  const fmgInvoice = tab('fmg-invoice', 'invoice');
  const digitalInvoice = tab('digital-invoice', 'invoice', { companyKey: 'digital_empire' });
  const quotation = tab('fmg-quotation', 'quotation');
  let state = initialWorkspaceTabs();
  for (const candidate of [fmgInvoice, digitalInvoice, quotation]) state = openWorkspaceTab(state, candidate);
  state = openWorkspaceTab(state, tab('not-added', 'invoice', { companyKey: 'digital_empire' }));
  assert.equal(state.activeId, digitalInvoice.id);
  assert.equal(state.tabs.length, 4);
  assert.strictEqual(state.tabs.find(item => item.id === fmgInvoice.id), fmgInvoice);
  state = openWorkspaceTab(state, tab('saved', 'invoice', { editing: document(50) }));
  assert.equal(state.tabs.length, 5);
  assert.equal(state.activeId, 'saved');
});

test('work-order deep links keep target-specific tabs without replacing the general list', () => {
  const list = tab('orders', 'work-order');
  const first = tab('order-7', 'work-order', { orderId: 7 });
  const second = tab('order-8', 'work-order', { orderId: 8 });
  let state = initialWorkspaceTabs();
  for (const candidate of [list, first, second]) state = openWorkspaceTab(state, candidate);
  state = openWorkspaceTab(state, tab('unused', 'work-order', { orderId: 7 }));
  assert.equal(state.activeId, first.id);
  assert.equal(state.tabs.length, 4);
  assert.strictEqual(state.tabs.find(item => item.id === list.id), list);
  assert.strictEqual(state.tabs.find(item => item.id === second.id), second);
  assert.equal(openWorkspaceTab(state, tab('unused-list', 'work-order')).activeId, list.id);
});

test('selecting unknown/current tabs is harmless and back restores visited tabs in order', () => {
  let state = initialWorkspaceTabs();
  assert.strictEqual(selectWorkspaceTab(state, 'missing'), state);
  assert.strictEqual(selectWorkspaceTab(state, 'home'), state);
  assert.strictEqual(backWorkspaceTab(state), state);
  state = openWorkspaceTab(state, tab('tasks', 'tasks'));
  state = openWorkspaceTab(state, tab('treasury', 'treasury'));
  state = selectWorkspaceTab(state, 'tasks');
  assert.deepEqual(state.history, ['home', 'tasks', 'treasury']);
  state = backWorkspaceTab(state);
  assert.equal(state.activeId, 'treasury');
  state = backWorkspaceTab(state);
  assert.equal(state.activeId, 'tasks');
  state = backWorkspaceTab(state);
  assert.equal(state.activeId, 'home');
  assert.deepEqual(state.history, []);
});

test('talent account shortcuts preserve separate mounted statements and the account overview',()=>{
  let state=initialWorkspaceTabs();
  for(const page of [tab('crew-overview','crew-ledger'),tab('crew-2','crew-ledger',{crewId:2}),tab('crew-3','crew-ledger',{crewId:3})]) state=openWorkspaceTab(state,page);
  assert.equal(state.tabs.length,4);
  assert.equal(openWorkspaceTab(state,tab('unused','crew-ledger',{crewId:2})).activeId,'crew-2');
  assert.equal(openWorkspaceTab(state,tab('unused','crew-ledger',{crewId:null})).activeId,'crew-overview');
  assert.equal(restrictWorkspaceTabs(state,['home']).tabs.length,1);
});

test('selection without remembering preserves history and long navigation remains bounded', () => {
  let state = openWorkspaceTab(initialWorkspaceTabs(), tab('tasks', 'tasks'));
  const history = state.history;
  state = selectWorkspaceTab(state, 'home', false);
  assert.strictEqual(state.history, history);
  for (let i = 0; i < 100; i++) state = selectWorkspaceTab(state, i % 2 ? 'home' : 'tasks');
  assert.ok(state.history.length <= 50);
});

test('closing an inactive page preserves the active descriptor and removes stale back entries', () => {
  let state = openWorkspaceTab(initialWorkspaceTabs(), tab('tasks', 'tasks'));
  state = openWorkspaceTab(state, tab('treasury', 'treasury'));
  const active = state.tabs.find(item => item.id === state.activeId);
  const next = closeWorkspaceTab(state, 'tasks');
  assert.equal(next.activeId, 'treasury');
  assert.strictEqual(next.tabs.find(item => item.id === next.activeId), active);
  assert.ok(!next.history.includes('tasks'));
  assert.equal(backWorkspaceTab(next).activeId, 'home');
  assert.strictEqual(closeWorkspaceTab(next, 'missing'), next);
  assert.equal(state.tabs.length, 3);
});

test('closing the active page returns to the most recently visited surviving page', () => {
  let state = openWorkspaceTab(initialWorkspaceTabs(), tab('tasks', 'tasks'));
  state = openWorkspaceTab(state, tab('treasury', 'treasury'));
  state = selectWorkspaceTab(state, 'tasks');
  state = closeWorkspaceTab(state, 'tasks');
  assert.equal(state.activeId, 'treasury');
  assert.deepEqual(state.history, ['home']);
  assert.equal(backWorkspaceTab(state).activeId, 'home');
});

test('closing an active page without history selects its neighbour and closing the last resets safely', () => {
  const treasury = tab('treasury', 'treasury');
  const next = closeWorkspaceTab({ tabs: [tab('tasks', 'tasks'), treasury, tab('users', 'users')], activeId: 'treasury', history: [] }, 'treasury');
  assert.equal(next.activeId, 'users');
  const reset = closeWorkspaceTab({ tabs: [treasury], activeId: treasury.id, history: [treasury.id] }, treasury.id);
  assert.deepEqual(reset, initialWorkspaceTabs());
  assert.notStrictEqual(reset.tabs[0], treasury);
});

test('permission filtering removes forbidden tabs/history while preserving allowed page identity', () => {
  let state = openWorkspaceTab(initialWorkspaceTabs(), tab('tasks', 'tasks'));
  state = openWorkspaceTab(state, tab('users', 'users'));
  state = openWorkspaceTab(state, tab('treasury', 'treasury'));
  const tasks = state.tabs.find(item => item.id === 'tasks');
  const next = restrictWorkspaceTabs(state, ['home', 'tasks']);
  assert.deepEqual(next.tabs.map(item => item.id), ['home', 'tasks']);
  assert.equal(next.activeId, 'home');
  assert.strictEqual(next.tabs.find(item => item.id === 'tasks'), tasks);
  assert.ok(next.history.every(id => next.tabs.some(item => item.id === id)));
  assert.equal(restrictWorkspaceTabs(selectWorkspaceTab(state, 'tasks'), ['home', 'tasks']).activeId, 'tasks');
  assert.deepEqual(restrictWorkspaceTabs({ tabs: [tab('users', 'users')], activeId: 'users', history: ['users'] }, ['home']), initialWorkspaceTabs());
  assert.equal(state.tabs.length, 4);
});
