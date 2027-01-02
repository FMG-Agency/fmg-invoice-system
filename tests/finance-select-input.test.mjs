import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {ClientFinancePanel} from './app/components/ClientFinancePanel';", resolveDir: process.cwd()},
  outfile: 'work/finance-select-input-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'finance-selection-hooks', setup(builder) {
    builder.onResolve({filter: /^react$/}, () => ({path: 'hooks', namespace: 'finance-selection-fixture'}));
    builder.onResolve({filter: /\/ClientAccountPanel$/}, () => ({path: 'account', namespace: 'finance-selection-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'finance-selection-fixture'}, ({path}) => ({contents: path === 'account'
      ? 'export const ClientAccountPanel = () => null;'
      : `export const useState = initial => globalThis.financeSelectionHooks.useState(initial);
         export const useMemo = callback => callback();
         export const useEffect = () => {};`}));
  }}],
});
const {ClientFinancePanel} = await import('../work/finance-select-input-test.mjs');

const clients = [10, 20, 30].map(id => ({id, companyName: `Client ${id}`, name: `Owner ${id}`, monthlyFee: 1250, agencyKey: 'fmg', lifecycleStatus: 'active', activity: '', paymentSchedule: ''}));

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

function harness() {
  const slots = [];
  const queue = [];
  let cursor = 0;
  const hooks = {useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = index === 1
      ? {year: 2026, clients, summaries: [], retainers: []}
      : typeof initial === 'function' ? initial() : initial;
    return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
  }};
  const render = () => {
    cursor = 0;
    globalThis.financeSelectionHooks = hooks;
    return ClientFinancePanel({mode: 'monthly', initialClients: clients, showToast() {}});
  };
  const nodes = () => elements(render());
  const flush = () => {while (queue.length) queue.shift()();};
  const field = caption => {
    const label = nodes().find(node => node.type === 'label' && text(node.props.children?.[0]).trim() === caption);
    assert.ok(label, `Field ${caption} exists`);
    return elements(label).find(node => node.type === 'select' || node.type === 'input');
  };
  const change = (caption, value) => {
    const selected = field(caption);
    const target = {value: String(value)};
    const event = {target, currentTarget: target};
    selected.props.onChange(event);
    // React can restore a controlled DOM value before its queued state updater
    // runs. The real callback must retain the selected primitive independently.
    target.value = String(selected.props.value);
    event.currentTarget = null;
    flush();
  };
  const open = nodes().find(node => node.type === 'button' && text(node).trim() === 'Apply monthly plan');
  assert.ok(open);
  open.props.onClick();
  flush();
  return {field, change};
}

for (const [caption, selections] of [
  ['Client', [20, 30, 10]],
  ['From month', [2, 5, 1]],
  ['To month', [10, 8, 12]],
  ['Status', ['confirmed', 'paused', 'planned']],
]) {
  test(`monthly finance: ${caption} sticks on the first change with deferred updates`, () => {
    const form = harness();
    for (const value of selections) {
      form.change(caption, value);
      assert.equal(form.field(caption).props.value, value);
      assert.equal(form.field('Monthly amount').props.value, 1250, 'Selection does not change the financial amount');
    }
  });
}

test('monthly finance: editing several selections retains every chosen field', () => {
  const form = harness();
  const choices = [['Client', 30], ['From month', 3], ['To month', 11], ['Status', 'confirmed']];
  for (const [caption, value] of choices) form.change(caption, value);
  for (const [caption, value] of choices) assert.equal(form.field(caption).props.value, value);
  assert.equal(form.field('Monthly amount').props.value, 1250);
});
