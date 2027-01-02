import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive:true});
await build({stdin:{contents:"export {MultiSelectFilter} from './app/components/MultiSelectFilter'; export * from './app/lib/filters';",resolveDir:process.cwd()},outfile:'work/multi-select-filter-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic',plugins:[{name:'filter-hooks',setup(builder){
  builder.onResolve({filter:/^react$/},()=>({path:'hooks',namespace:'multi-filter-test'}));
  builder.onResolve({filter:/\.module\.css$/},()=>({path:'styles',namespace:'multi-filter-test'}));
  builder.onLoad({filter:/.*/,namespace:'multi-filter-test'},({path})=>({contents:path==='styles'?'export default {};':
    'export const useState=initial=>globalThis.multiFilterHooks.useState(initial); export const useRef=initial=>({current:initial}); export const useId=()=>"filter-fixture"; export const useLayoutEffect=()=>{};'}));
}}]});
const {MultiSelectFilter,matchesFilter,matchesAnyFilter,toggleFilterValue}=await import('../work/multi-select-filter-test.mjs');
const elements=node=>Array.isArray(node)?node.flatMap(elements):node?.props?[node,...elements(node.props.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node==null||typeof node==='boolean'?'':typeof node==='object'?text(node.props?.children):String(node);
function harness(t){
  const previous=globalThis.multiFilterHooks,slots=[];let cursor=0;
  const props={label:'Employee',allLabel:'All employees',ariaLabel:'Filter employees',value:[],options:[{value:'1',label:'Alia'},{value:'2',label:'Basma'},{value:'3',label:'Catherine',disabled:true}],onChange:values=>{props.value=values;}};
  globalThis.multiFilterHooks={useState(initial){const index=cursor++;if(!(index in slots))slots[index]=initial;return[slots[index],next=>{slots[index]=typeof next==='function'?next(slots[index]):next;}];}};
  t.after(()=>{globalThis.multiFilterHooks=previous;});
  const nodes=()=>{cursor=0;return elements(MultiSelectFilter(props));};
  const trigger=()=>nodes().find(node=>node.props['aria-haspopup']==='dialog');
  const checkbox=name=>elements(nodes().find(node=>node.type==='label'&&text(node)===name)).find(node=>node.type==='input');
  const click=name=>nodes().find(node=>node.type==='button'&&text(node)===name).props.onClick();
  const find=query=>{const input=nodes().find(node=>node.type==='input'&&node.props.type==='search');input.props.onChange({currentTarget:{value:query}});};
  return {props,nodes,trigger,checkbox,click,find};
}

test('shared multi-select keeps multiple choices without closing and supports clearing to all',t=>{
  const view=harness(t);view.trigger().props.onClick();
  assert.equal(view.trigger().props['aria-expanded'],true);
  view.checkbox('Alia').props.onChange();view.checkbox('Basma').props.onChange();
  assert.deepEqual(view.props.value,['1','2']);
  assert.equal(view.checkbox('Alia').props.checked,true);assert.equal(view.checkbox('Basma').props.checked,true);
  assert.equal(view.trigger().props['aria-expanded'],true);assert.equal(view.trigger().props.title,'Alia, Basma');
  assert.ok(text(view.trigger()).includes('+1'));
  view.checkbox('Alia').props.onChange();assert.deepEqual(view.props.value,['2']);
  view.click('Clear');assert.deepEqual(view.props.value,[]);assert.equal(view.trigger().props.title,'All employees');
});

test('searching options preserves selected values that are temporarily hidden',t=>{
  const view=harness(t);view.trigger().props.onClick();view.checkbox('Alia').props.onChange();
  view.find(' bAs ');assert.equal(view.checkbox('Alia'),undefined);assert.ok(view.checkbox('Basma'));
  view.checkbox('Basma').props.onChange();assert.deepEqual(view.props.value,['1','2']);
  view.find('missing');assert.ok(view.nodes().some(node=>node.type==='p'&&text(node)==='No matching options.'));
  view.click('All employees');assert.deepEqual(view.props.value,[]);
  view.find('');assert.equal(view.checkbox('Catherine').props.disabled,true);
});

test('rapid checkbox changes before a parent rerender keep every selected value',t=>{
  const view=harness(t);view.trigger().props.onClick();
  const nodes=view.nodes();
  const checkbox=name=>elements(nodes.find(node=>node.type==='label'&&text(node)===name)).find(node=>node.type==='input');
  checkbox('Alia').props.onChange();
  checkbox('Basma').props.onChange();
  assert.deepEqual(view.props.value,['1','2']);
  checkbox('Alia').props.onChange();
  assert.deepEqual(view.props.value,['2']);
});

test('empty selections match all, selected values combine with OR, and filtering never duplicates or mutates rows',()=>{
  const rows=Object.freeze([{id:1,status:'open',people:[1,2]},{id:2,status:'closed',people:[2]},{id:3,status:'open',people:[3]}].map(Object.freeze));
  assert.equal(matchesFilter([],null),true);
  assert.equal(matchesFilter(['1'],1),true);
  assert.equal(matchesAnyFilter([],[]),true);
  const result=rows.filter(row=>matchesAnyFilter(['1','2','2'],row.people)&&matchesFilter(['open','closed'],row.status));
  assert.deepEqual(result.map(row=>row.id),[1,2]);
  const selected=Object.freeze(['1','2']);assert.deepEqual(toggleFilterValue(selected,'1'),['2']);assert.deepEqual(toggleFilterValue(selected,'3'),['1','2','3']);assert.deepEqual(selected,['1','2']);
});
