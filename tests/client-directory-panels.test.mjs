import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: `export {WorkOrderPanel} from './app/components/WorkOrderPanel'; export {AccessPanel} from './app/components/AccessPanel'; export {ClientPortalAdmin} from './app/components/ClientPortalPanel'; export {PlanTaskLauncher} from './app/components/TasksPanel';`, resolveDir: process.cwd()},
  outfile: 'work/client-directory-panels-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'client-directory-hooks', setup(builder) {
    builder.onLoad({filter: /TasksPanel\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {PlanTaskLauncher};`, loader: 'tsx'}));
    builder.onResolve({filter: /^react$|\.module\.css$|^next\/image$|^\.\/(WorkspacePane|MultiSelectFilter|NotificationCenter|ProductArrivals|TaskTimingFields)$/}, ({path}) => ({path, namespace: 'directory-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'directory-fixture'}, ({path}) => ({contents:
      path.endsWith('.css') ? 'export default {};' : path === 'next/image' ? 'export default function Image(){return null;}' : path === './WorkspacePane' ? 'export const useWorkspaceActive=()=>false;' : path !== 'react' ? `export const ${path.slice(2)}=()=>null;` : `
        export const useState=initial=>globalThis.clientDirectoryHooks.useState(initial);
        export const useRef=initial=>globalThis.clientDirectoryHooks.useRef(initial);
        export const useEffect=(callback,deps)=>globalThis.clientDirectoryHooks.useEffect(callback,deps);
        export const useMemo=callback=>callback(); export const useCallback=callback=>callback;
        export const useId=()=> 'fixture-id';`
    }));
  }}],
});
const {WorkOrderPanel, AccessPanel, ClientPortalAdmin, PlanTaskLauncher} = await import('../work/client-directory-panels-test.mjs');
const settle = () => new Promise(resolve => setImmediate(resolve));
const response = data => ({ok: true, json: async () => data});
function deferred() { let resolve; const promise = new Promise(done => {resolve=done;}); return {promise,resolve}; }
function elements(node) { return Array.isArray(node) ? node.flatMap(elements) : node?.props ? [node,...elements(node.props.children)] : []; }
function text(node) { return Array.isArray(node) ? node.map(text).join('') : node == null || typeof node === 'boolean' ? '' : typeof node === 'object' ? text(node.props?.children) : String(node); }
function harness(Component, initialProps) {
  const slots=[], effects=[]; let cursor=0; const props={...initialProps};
  const hooks={
    useState(initial) { const i=cursor++; if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial; return [slots[i],next=>{slots[i]=typeof next==='function'?next(slots[i]):next;}]; },
    useRef(initial) { const i=cursor++; if(!(i in slots))slots[i]={current:initial}; return slots[i]; },
    useEffect(callback,deps) { const i=cursor++, previous=slots[i]; if(!previous || !deps || deps.some((value,index)=>!Object.is(value,previous.deps[index]))) { slots[i]={deps,cleanup:previous?.cleanup}; effects.push(()=>{slots[i].cleanup?.();slots[i].cleanup=callback();}); } },
  };
  const render=()=>{cursor=0;globalThis.clientDirectoryHooks=hooks;const tree=Component(props);while(effects.length)effects.shift()();return tree;};
  const nodes=()=>elements(render());
  const button=caption=>{const found=nodes().find(node=>node.type==='button'&&text(node).trim()===caption);assert.ok(found,caption);return found;};
  const field=(caption,type='select')=>{const label=nodes().find(node=>node.type==='label'&&text(node.props.children?.[0]).trim().startsWith(caption));const found=elements(label).find(node=>node.type===type);assert.ok(found,caption);return found;};
  const change=(caption,value,type='select')=>{const target={value:String(value)};field(caption,type).props.onChange({target,currentTarget:target});render();};
  const update=next=>{Object.assign(props,next);return render();};
  const unmount=()=>{for(const slot of slots)slot?.cleanup?.();};
  return {render,nodes,button,field,change,update,unmount};
}
const client=id=>({id,name:`Brand ${id}`,companyName:`Brand ${id}`,ownerName:'Owner',lifecycleStatus:'active',agencyKey:'fmg'});
const production=clients=>({role:'administrator',orders:[],clients,catalog:[],crew:[],canManageDirectory:true,pendingContentCount:0,pendingProductionCount:0,pendingOperationsCount:0,finalApprovedCount:0});
const access=clients=>({users:[],employees:[],clients});
const portal=(clients, id=10)=>({client:clients.find(row=>row.id===id),clients,years:[2027],plans:[],planning:{designers:[{id:5,displayName:'Designer'}],schedules:[],managers:[],managerId:null}});

test('work-order client refresh preserves a draft and filters without reopening its initial deep link', async t=>{
  const requests=[],messages=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{const wait=deferred();requests.push({url,options,...wait});return wait.promise;});
  const view=harness(WorkOrderPanel,{showToast:message=>messages.push(message),initialOrderId:404,clientRevision:'one'});
  t.after(view.unmount);view.render();requests[0].resolve(response(production([client(1)])));await settle();view.render();
  assert.equal(messages.length,1);
  view.button('New work order').props.onClick();view.change('Client',1);
  const search=view.nodes().find(node=>node.type==='input'&&node.props['aria-label']==='Search work orders');
  assert.ok(search);search.props.onChange({target:{value:'unfinished search'}});view.render();
  view.update({clientRevision:'two'});assert.equal(view.field('Client').props.value,1);
  requests[1].resolve(response(production([client(1),client(2)])));await settle();view.render();
  assert.equal(view.field('Client').props.value,1);assert.match(text(view.field('Client')),/Brand 2/);
  assert.equal(view.nodes().find(node=>node.type==='input'&&node.props['aria-label']==='Search work orders').props.value,'unfinished search');
  assert.equal(messages.length,1,'Initial order notice must not run again on directory changes');
  view.update({clientRevision:'three'});requests[2].resolve({ok:false,json:async()=>({error:'Temporary failure'})});await settle();view.render();
  assert.match(text(view.field('Client')),/Brand 2/);assert.equal(view.field('Client').props.value,1);
});

test('user access refresh keeps the selected client and aborts a stale load before saving',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{const wait=deferred();requests.push({url,options,...wait});return wait.promise;});
  const view=harness(AccessPanel,{showToast(){},clientRevision:'one'});t.after(view.unmount);view.render();
  requests[0].resolve(response(access([client(1)])));await settle();view.render();
  view.nodes().filter(node=>node.type==='button'&&node.props.role==='tab')[1].props.onClick();view.render();
  view.button('Add client user').props.onClick();view.change('Linked client',1);
  view.change('Username','fixture.user','input');view.change('Temporary password','FixtureOnly123','input');
  view.update({clientRevision:'two'});requests[1].resolve(response(access([client(1),client(2)])));await settle();view.render();
  assert.equal(view.field('Linked client').props.value,1);assert.match(text(view.field('Linked client')),/Brand 2/);
  assert.equal(view.field('Username','input').props.value,'fixture.user');
  view.update({clientRevision:'three'});const stale=requests[2];
  const save=view.nodes().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});view.render();
  assert.equal(stale.options.signal.aborted,true);
  view.update({clientRevision:'four'});assert.equal(requests.length,4,'No background read while POST is pending');
  stale.resolve(response(access([client(9)])));await settle();assert.doesNotMatch(text(view.field('Linked client')),/Brand 9/);
  requests[3].resolve(response(access([client(1),client(2)])));await save;view.render();
  assert.equal(requests.length,5,'Latest directory revision is fetched after save');
  requests[4].resolve(response(access([client(1),client(2),client(3)])));await settle();view.render();
  assert.ok(view.nodes().some(node=>node.type==='strong'&&text(node)==='Brand 3'));
});

test('portal refresh retains the selected client, month and mounted editors while awaiting fresh data',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{const wait=deferred();requests.push({url,options,...wait});return wait.promise;});
  const view=harness(ClientPortalAdmin,{showToast(){},clientRevision:'one'});t.after(view.unmount);view.render();
  requests[0].resolve(response(portal([client(10)])));await settle();view.render();requests[1].resolve(response(portal([client(10)])));await settle();view.render();
  const editor=view.nodes().find(node=>node.props.part===1&&typeof node.props.onUpdate==='function');assert.ok(editor);
  view.update({clientRevision:'two'});
  assert.ok(view.nodes().some(node=>node.type===editor.type&&node.key===editor.key),'Background refresh keeps the editor mounted');
  const remote=portal([client(10),client(20)]);
  remote.plans=[{id:50,clientId:10,year:editor.props.year,month:editor.props.month,part:1,updatedAt:'remote-change',title:'Changed remotely',url:'https://example.test/changed',notes:'Remote note',published:false}];
  remote.planning.schedules=[{slot:[10,editor.props.year,editor.props.month,1].join('/'),startAt:'2027-01-02T15:00',deadlineAt:'2027-01-03T15:00',designerId:9}];
  remote.client={...remote.client,portalLogoAvailable:true,portalLogoUpdatedAt:'remote-logo-change'};
  requests[2].resolve(response(remote));await settle();view.render();
  assert.equal(view.field('Active clients').props.value,10);assert.match(text(view.field('Active clients')),/Brand 20/);
  assert.ok(view.nodes().some(node=>node.type===editor.type&&node.key===editor.key),'Remote plan.updatedAt must not remount an unsaved plan editor during a directory refresh');
  assert.equal(view.nodes().find(node=>node.type===editor.type&&node.key===editor.key).props.plan,undefined,'Plan data stays at the editing snapshot');
  view.update({clientRevision:'three'});const stale=requests[3],save=deferred();
  const saving=editor.props.onUpdate(save.promise,'Saved');view.render();assert.equal(stale.options.signal.aborted,true);
  view.update({clientRevision:'four'});assert.equal(requests.length,4);
  stale.resolve(response(portal([client(10),client(99)])));await settle();assert.doesNotMatch(text(view.field('Active clients')),/Brand 99/);
  save.resolve(response(portal([client(10),client(20)])));await saving;view.render();assert.equal(requests.length,5);
  requests[4].resolve(response(portal([client(10),client(20),client(30)])));await settle();view.render();
  assert.equal(view.field('Active clients').props.value,10);assert.match(text(view.field('Active clients')),/Brand 30/);
});

test('monthly plan client refresh preserves selection and the detailed assignment editor',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{const wait=deferred();requests.push({url,options,...wait});return wait.promise;});
  const view=harness(PlanTaskLauncher,{showToast(){},close(){},clientRevision:'one'});t.after(view.unmount);view.render();
  requests[0].resolve(response(portal([client(10)])));await settle();view.render();requests[1].resolve(response(portal([client(10)])));await settle();view.render();
  view.change('Plan part',2);view.update({clientRevision:'two'});assert.equal(view.field('Client').props.disabled,false);
  requests[2].resolve(response(portal([client(10),client(20)])));await settle();view.render();
  assert.equal(view.field('Client').props.value,10);assert.equal(view.field('Plan part').props.value,2);assert.match(text(view.field('Client')),/Brand 20/);
  view.nodes().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});const editing=view.render();
  assert.equal(editing.props.plan.clientId,10);assert.equal(editing.props.plan.part,2);
  const pending=view.update({clientRevision:'three'});assert.equal(pending.type,editing.type);assert.equal(pending.key,editing.key);
  const remote=portal([client(10),client(20),client(30)]);
  remote.planning.schedules=[{slot:[10,editing.props.plan.year,editing.props.plan.month,2].join('/'),startAt:'2030-01-01T15:00',deadlineAt:'2030-02-01T15:00',designerId:99}];
  requests[3].resolve(response(remote));await settle();const updated=view.render();
  assert.equal(updated.type,editing.type);assert.equal(updated.key,editing.key);assert.equal(updated.props.plan.clientId,10);assert.equal(updated.props.plan.part,2);
  assert.equal(updated.props.plan.startAt,editing.props.plan.startAt);assert.equal(updated.props.plan.deadlineAt,editing.props.plan.deadlineAt);assert.equal(updated.props.plan.designerId,editing.props.plan.designerId);
});
