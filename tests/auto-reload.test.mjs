import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

await mkdir(new URL('../work/auto-reload/', import.meta.url), {recursive:true});
const output = new URL('../work/auto-reload/controller.mjs', import.meta.url);
await build({entryPoints:[fileURLToPath(new URL('../app/lib/auto-reload.ts', import.meta.url))],outfile:fileURLToPath(output),bundle:true,platform:'node',format:'esm'});
const {startAutomaticReload,AUTO_RELOAD_TIMINGS}=await import(output.href);

class Events {
  handlers=new Map();
  addEventListener(name, listener){if(!this.handlers.has(name))this.handlers.set(name,new Set());this.handlers.get(name).add(listener);}
  removeEventListener(name,listener){this.handlers.get(name)?.delete(listener);}
  fire(name,options={}){for(const listener of [...(this.handlers.get(name)||[])])listener({type:name,isTrusted:true,target:null,...options});}
  listenerCount(){return [...this.handlers.values()].reduce((sum,list)=>sum+list.size,0);}
}
function element(options={}){
  return {nodeType:1,isConnected:true,visible:true,editable:false,safe:false,attributes:new Set(),style:{display:'block',visibility:'visible'},
    getClientRects(){return this.visible?[{}]:[];},
    matches(){return this.editable;},
    closest(selector){return selector.startsWith('[data-auto-reload-safe-input')?(this.safe?this:null):selector.startsWith('[data-auto-reload-control')?(this.control?this:null):(this.editable?this:null);},
    hasAttribute(name){return this.attributes.has(name);},...options};
}
function fixture({fetchImpl=()=>Promise.resolve({ok:true}),timings={}}={}){
  let now=0,nextId=0,reloaded=0,observer;
  const timers=new Map(),countdowns=[];
  const doc=Object.assign(new Events(),{visibilityState:'visible',activeElement:null,documentElement:{},surfaces:[],files:[],media:[],
    querySelectorAll(selector){return selector==='input[type="file"]'?this.files:selector==='video,audio'?this.media:this.surfaces;}});
  const win=Object.assign(new Events(),{document:doc,navigator:{onLine:true},fetch:fetchImpl,
    getComputedStyle:target=>target.style,
    setInterval(callback,delay){const id=++nextId;timers.set(id,{callback,delay,due:now+delay});return id;},
    clearInterval:id=>timers.delete(id),
    MutationObserver:class{constructor(callback){return observer={callback,connected:false,observe(){this.connected=true;},disconnect(){this.connected=false;}};}}});
  const controller=startAutomaticReload({window:win,document:doc,now:()=>now,timings:{maxAgeMs:10_000,idleMs:2_000,countdownMs:3_000,postponeMs:5_000,checkEveryMs:1_000,mutationGraceMs:2_000,...timings},onCountdown:value=>countdowns.push(value),onReload:()=>reloaded++});
  return {win,doc,controller,countdowns,timers,fetchImpl,get reloaded(){return reloaded;},get now(){return now;},get observer(){return observer;},
    advance(duration){const end=now+duration;while(timers.size){const next=[...timers.values()].reduce((best,timer)=>timer.due<best.due?timer:best);if(next.due>end)break;now=next.due;next.due+=next.delay;next.callback();}now=end;},
    mutateDom(){if(observer.connected)observer.callback();}};
}
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}

test('automatic reload uses 15-minute age, one countdown, and cleans up after exactly one navigation',()=>{
  assert.deepEqual(AUTO_RELOAD_TIMINGS,{maxAgeMs:900_000,idleMs:60_000,countdownMs:15_000,postponeMs:300_000,checkEveryMs:1_000,mutationGraceMs:60_000});
  const f=fixture();f.advance(9_000);assert.deepEqual(f.countdowns,[]);f.advance(1_000);assert.deepEqual(f.countdowns,[3]);f.advance(3_000);
  assert.equal(f.reloaded,1);assert.deepEqual(f.countdowns,[3,2,1,null]);assert.equal(f.win.fetch,f.fetchImpl);assert.equal(f.doc.listenerCount()+f.win.listenerCount(),0);assert.equal(f.observer.connected,false);f.advance(100_000);assert.equal(f.reloaded,1);
});

test('real activity cancels countdown and waits for idle; timer-created synthetic events cannot prolong a stale page',()=>{
  const f=fixture();f.advance(10_000);f.doc.fire('scroll');assert.equal(f.countdowns.at(-1),null);f.advance(1_000);assert.equal(f.reloaded,0);f.advance(1_000);assert.equal(f.countdowns.at(-1),3);
  f.doc.fire('keydown',{isTrusted:false});f.advance(3_000);assert.equal(f.reloaded,1);
});

test('postpone cancels countdown for five minutes by default and is safe after disposal',()=>{
  const f=fixture();f.advance(10_000);f.controller.postpone();f.advance(4_000);assert.equal(f.countdowns.at(-1),null);assert.equal(f.reloaded,0);f.advance(1_000);assert.equal(f.countdowns.at(-1),3);f.advance(3_000);assert.equal(f.reloaded,1);f.controller.postpone();assert.equal(f.timers.size,0);
});

test('postpone control survives pointerdown and keyboard activation before its click handler runs',()=>{
  const f=fixture();f.advance(10_000);const button=element({control:true});f.doc.fire('pointerdown',{target:button});f.doc.fire('keydown',{target:button});assert.equal(f.countdowns.at(-1),3,'notice remains mounted for click');f.controller.postpone();assert.equal(f.countdowns.at(-1),null);f.advance(4_000);assert.equal(f.reloaded,0);f.controller.dispose();
  const editing=fixture();editing.advance(10_000);editing.doc.fire('input',{target:element({control:true,editable:true})});assert.equal(editing.countdowns.at(-1),null,'editing is never exempted by a notice marker');editing.advance(20_000);assert.equal(editing.reloaded,0);editing.controller.dispose();
});

test('forms, invoice editors, dialogs and explicit queued-work guards defer rather than discard drafts',()=>{
  for(const surface of ['form','invoice-editor','dialog','queued-work','contenteditable']){
    const f=fixture();const block=element({kind:surface});f.doc.surfaces=[block];f.advance(50_000);assert.equal(f.reloaded,0,surface);assert.deepEqual(f.countdowns,[]);
    block.visible=false;f.advance(4_000);assert.equal(f.reloaded,1,`${surface} can reload after leaving the surface`);
  }
  const f=fixture();f.advance(10_000);f.doc.surfaces=[element({kind:'late-modal'})];f.mutateDom();assert.equal(f.countdowns.at(-1),null);f.advance(3_000);assert.equal(f.reloaded,0);f.controller.dispose();
});

test('trusted dirty controls protect unfocused edits until removed; only marked safe filters are exempt',()=>{
  const f=fixture();const control=element({editable:true});f.doc.fire('input',{target:control});f.advance(50_000);assert.equal(f.reloaded,0);control.visible=false;f.advance(5_000);assert.equal(f.reloaded,0,'hidden connected drafts remain protected');control.isConnected=false;f.advance(4_000);assert.equal(f.reloaded,1);
  const safe=fixture();const filter=element({editable:true,safe:true});safe.doc.fire('change',{target:filter});safe.doc.activeElement=filter;safe.advance(20_000);assert.equal(safe.reloaded,0,'focused safe filter still defers');safe.doc.activeElement=null;safe.advance(4_000);assert.equal(safe.reloaded,1);
  const synthetic=fixture();synthetic.doc.fire('input',{target:element({editable:true}),isTrusted:false});synthetic.advance(13_000);assert.equal(synthetic.reloaded,1);
});

test('background, offline, selected files and playing media cancel countdown; visibility return gets a full notice',()=>{
  const f=fixture();f.advance(10_000);f.doc.visibilityState='hidden';f.doc.fire('visibilitychange');assert.equal(f.countdowns.at(-1),null);f.advance(30_000);assert.equal(f.reloaded,0);f.doc.visibilityState='visible';f.doc.fire('visibilitychange');assert.equal(f.countdowns.at(-1),3);
  f.win.navigator.onLine=false;f.win.fire('offline');f.advance(10_000);assert.equal(f.reloaded,0);f.win.navigator.onLine=true;f.win.fire('online');assert.equal(f.countdowns.at(-1),3);
  f.doc.files=[element({visible:false,files:[{}]})];f.advance(3_000);assert.equal(f.reloaded,0);f.doc.files=[];f.doc.media=[{paused:false,ended:false}];f.advance(5_000);assert.equal(f.reloaded,0);f.doc.media[0].paused=true;f.advance(4_000);assert.equal(f.reloaded,1);
});

test('mutating fetches preserve responses, errors and arguments, block navigation, and add a settling grace',async()=>{
  const first=deferred(),second=deferred(),calls=[];let index=0;
  const f=fixture({fetchImpl:(...args)=>{calls.push(args);return index++===0?first.promise:second.promise;}});
  f.advance(10_000);const input={method:'PATCH'},init={headers:{'x-test':'unchanged'}};const response={ok:true,unique:Symbol()};const promise=f.win.fetch(input,init);assert.equal(f.countdowns.at(-1),null);f.advance(50_000);assert.equal(f.reloaded,0);first.resolve(response);assert.equal(await promise,response);assert.deepEqual(calls[0],[input,init]);
  f.advance(1_000);assert.equal(f.countdowns.at(-1),null);f.advance(1_000);assert.equal(f.countdowns.at(-1),3);
  const error=new Error('Network failed');const rejected=f.win.fetch('/api/test',{method:'DELETE'});const assertion=assert.rejects(rejected,received=>received===error);second.reject(error);await assertion;f.advance(1_000);assert.equal(f.reloaded,0);f.advance(4_000);assert.equal(f.reloaded,1);
});

test('read-only fetches never defer reload and cleanup does not overwrite a later fetch wrapper',async()=>{
  const response={ok:true};const pending=Promise.resolve(response);const f=fixture({fetchImpl:()=>pending});assert.equal(f.win.fetch('/api/test'),pending);assert.equal(await pending,response);f.advance(10_000);
  const ours=f.win.fetch;const external=(...args)=>ours(...args);f.win.fetch=external;f.controller.dispose();assert.equal(f.win.fetch,external);assert.equal(f.timers.size,0);assert.equal(f.observer.connected,false);assert.equal(f.doc.listenerCount()+f.win.listenerCount(),0);assert.equal(await f.win.fetch('/api/test',{method:'POST'}),response);f.advance(100_000);assert.equal(f.reloaded,0);
});

test('overlapping saves and synchronous fetch failures leave no stuck lock or early reload',async()=>{
  const one=deferred(),two=deferred();let calls=0;
  const f=fixture({fetchImpl:()=>++calls===1?one.promise:two.promise});f.advance(10_000);const a=f.win.fetch('/a',{method:'POST'}),b=f.win.fetch('/b',{method:'PUT'});one.resolve({ok:true});await a;f.advance(10_000);assert.equal(f.reloaded,0);two.resolve({ok:true});await b;f.advance(5_000);assert.equal(f.reloaded,1);
  const failure=new Error('Synchronous failure');const sync=fixture({fetchImpl:()=>{throw failure;}});sync.advance(10_000);assert.throws(()=>sync.win.fetch('/a',{method:'POST'}),error=>error===failure);sync.advance(5_000);assert.equal(sync.reloaded,1);
});
