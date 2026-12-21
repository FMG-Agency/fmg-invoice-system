import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const compiled=await build({entryPoints:['app/lib/auto-reload-resume.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {saveReloadView,takeReloadView}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
function storage() {
  const items=new Map();
  return {items,setItem:(key,value)=>items.set(key,value),getItem:key=>items.get(key)??null,removeItem:key=>items.delete(key)};
}

test('automatic reload restores only a permitted section for the same signed-in user, once',()=>{
  const store=storage();
  saveReloadView(store,'hana','tasks',1000);
  assert.deepEqual(JSON.parse([...store.items.values()][0]),{username:'hana',view:'tasks',at:1000});
  assert.equal(takeReloadView(store,'hana',['home','tasks'],1500),'tasks');
  assert.equal(takeReloadView(store,'hana',['home','tasks'],1600),null);
  saveReloadView(store,'hana','tasks',1000);
  assert.equal(takeReloadView(store,'sandy',['home','tasks'],1500),null);
  saveReloadView(store,'hana','users',1000);
  assert.equal(takeReloadView(store,'hana',['home','tasks'],1500),null);
});

test('stale, corrupt, future-dated or unavailable resume storage never interrupts login',()=>{
  const store=storage();
  saveReloadView(store,'hana','tasks',1000);
  assert.equal(takeReloadView(store,'hana',['tasks'],301000),null);
  saveReloadView(store,'hana','tasks',1000);
  assert.equal(takeReloadView(store,'hana',['tasks'],900),null);
  store.setItem('fmg:auto-reload-view','{bad json');
  assert.equal(takeReloadView(store,'hana',['tasks'],1500),null);
  const blocked={getItem(){throw new Error('Storage disabled');},setItem(){throw new Error('Storage disabled');},removeItem(){throw new Error('Storage disabled');}};
  assert.doesNotThrow(()=>saveReloadView(blocked,'hana','tasks'));
  assert.equal(takeReloadView(blocked,'hana',['tasks']),null);
});
