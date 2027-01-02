import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {WorkspacePane} from './app/components/WorkspacePane';", resolveDir: process.cwd()},
  outfile: 'work/workspace-pane-input-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'workspace-input-hooks', setup(builder) {
    builder.onResolve({filter: /^react$/}, () => ({path: 'hooks', namespace: 'workspace-input-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'workspace-input-fixture'}, () => ({contents: `
      export const createContext = value => ({value, Provider: function Provider(){}});
      export const useContext = context => context.value;
      export const useRef = initial => ({current: initial});
      export const useLayoutEffect = callback => globalThis.workspaceInputEffects.push(callback);
    `}));
  }}],
});
const {WorkspacePane} = await import('../work/workspace-pane-input-test.mjs');

// Mount the actual WorkspacePane effects with controlled DOM/timer stand-ins.
// Dispatching input and change must finish before its parent is notified, since
// a parent render during native capture restores a controlled select too soon.
function harness(t) {
  const old = Object.fromEntries(['Element', 'MutationObserver', 'window', 'workspaceInputEffects'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const calls = [], timers = new Map(), frames = new Map(), observers = [], windowListeners = new Map();
  let timerId = 0;
  class FixtureElement {
    constructor({editable = true, inForm = true, safe = false} = {}) {
      Object.assign(this, {editable, inForm, safe, isConnected: true});
    }
    closest(selector) {
      if (selector.includes('data-auto-reload-safe-input')) return this.safe ? this : null;
      if (selector.startsWith('input,textarea,select,')) return this.editable ? this : null;
      if (selector.startsWith('form,')) return this.inForm ? this : null;
      throw new Error(`Unexpected selector ${selector}`);
    }
  }
  const pane = {
    controls: new Set(), listeners: new Map(),
    contains(control) {return this.controls.has(control);},
    querySelectorAll() {return [];},
    addEventListener(type, callback) {this.listeners.set(type, callback);},
    removeEventListener(type, callback) {if (this.listeners.get(type) === callback) this.listeners.delete(type);},
  };
  class FixtureObserver {
    constructor(callback) {this.callback = callback; this.disconnected = false; observers.push(this);}
    observe() {}
    disconnect() {this.disconnected = true;}
    trigger() {if (!this.disconnected) this.callback([]);}
  }
  Object.assign(globalThis, {
    Element: FixtureElement, MutationObserver: FixtureObserver, workspaceInputEffects: [],
    window: {
      scrollX: 0, scrollY: 0, scrollTo() {},
      setTimeout(callback) {const id = ++timerId; timers.set(id, callback); return id;},
      clearTimeout(id) {timers.delete(id);},
      requestAnimationFrame(callback) {const id = ++timerId; frames.set(id, callback); return id;},
      cancelAnimationFrame(id) {frames.delete(id);},
      addEventListener(type, callback) {windowListeners.set(type, callback);},
      removeEventListener(type, callback) {if (windowListeners.get(type) === callback) windowListeners.delete(type);},
    },
  });
  const tree = WorkspacePane({id: 'tasks', active: true, onDirtyChange: (...args) => calls.push(args), children: null});
  tree.props.children.props.ref.current = pane;
  const cleanups = globalThis.workspaceInputEffects.map(effect => effect()).filter(value => typeof value === 'function');
  let disposed = false;
  const cleanup = () => {if (!disposed) {disposed = true; for (const dispose of cleanups.reverse()) dispose();}};
  t.after(() => {
    cleanup();
    for (const [key, descriptor] of Object.entries(old)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  return {
    calls, timers, pane, observers, cleanup,
    control(options) {const control = new FixtureElement(options); pane.controls.add(control); return control;},
    dispatch(type, target) {pane.listeners.get(type)?.({target});},
    mutate() {for (const observer of observers) observer.trigger();},
    remove(control) {control.isConnected = false; pane.controls.delete(control);},
    flush() {const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback();},
  };
}

test('workspace dirty notification waits until native input/change completes and coalesces both events', t => {
  const view = harness(t), control = view.control();
  view.dispatch('input', control);
  assert.deepEqual(view.calls, [], 'Input capture cannot synchronously rerender the parent');
  view.dispatch('change', control);
  view.mutate();
  assert.deepEqual(view.calls, [], 'Change and DOM observer also wait for the event sequence');
  assert.equal(view.timers.size, 1);
  view.flush();
  assert.deepEqual(view.calls, [['tasks', true]]);
  view.dispatch('input', control); view.dispatch('change', control); view.flush();
  assert.deepEqual(view.calls, [['tasks', true]], 'Already-dirty controls do not repeatedly notify the parent');
});

test('removing the last edited control clears dirty state, while another edited control keeps it dirty', t => {
  const view = harness(t), first = view.control(), second = view.control();
  view.dispatch('input', first); view.dispatch('change', second); view.flush();
  assert.deepEqual(view.calls, [['tasks', true]]);
  view.remove(first); view.mutate(); view.flush();
  assert.deepEqual(view.calls, [['tasks', true]]);
  view.remove(second); view.mutate();
  assert.deepEqual(view.calls, [['tasks', true]], 'DOM cleanup is also deferred');
  view.flush();
  assert.deepEqual(view.calls, [['tasks', true], ['tasks', false]]);
});

test('cancelled forms and controls outside an editing surface never produce a false dirty report', t => {
  const view = harness(t);
  for (const options of [{safe: true}, {inForm: false}, {editable: false}]) {
    const control = view.control(options);
    view.dispatch('input', control); view.dispatch('change', control);
  }
  assert.equal(view.timers.size, 0);
  const removed = view.control();
  view.dispatch('input', removed); view.remove(removed); view.mutate(); view.flush();
  assert.deepEqual(view.calls, [], 'A form removed before reporting is no longer dirty');
  const moved = view.control();
  view.dispatch('change', moved); view.pane.controls.delete(moved); view.flush();
  assert.deepEqual(view.calls, [], 'Connected controls moved outside this pane are ignored');
});

test('unmount cancels a pending report and detaches its listeners and observer', t => {
  const view = harness(t), control = view.control();
  view.dispatch('input', control);
  assert.equal(view.timers.size, 1);
  view.cleanup();
  assert.equal(view.timers.size, 0);
  assert.equal(view.pane.listeners.size, 0);
  assert.ok(view.observers.every(observer => observer.disconnected));
  view.flush();
  view.dispatch('change', control); view.mutate(); view.flush();
  assert.deepEqual(view.calls, []);
});
