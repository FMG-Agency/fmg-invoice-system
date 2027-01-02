import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive:true});
await build({stdin:{contents:"export {MultiSelectFilter} from './app/components/MultiSelectFilter'; export * from './app/lib/filters';",resolveDir:process.cwd()},outfile:'work/multi-select-filter-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic',plugins:[{name:'filter-hooks',setup(builder){
  builder.onResolve({filter:/^react$/},()=>({path:'hooks',namespace:'multi-filter-test'}));
  builder.onResolve({filter:/\.module\.css$/},()=>({path:'styles',namespace:'multi-filter-test'}));
  builder.onLoad({filter:/.*/,namespace:'multi-filter-test'},({path})=>({contents:path==='styles'?'export default {};':
    'export const useState=initial=>globalThis.multiFilterHooks.useState(initial); export const useRef=initial=>globalThis.multiFilterHooks.useRef(initial); export const useId=()=>"filter-fixture"; export const useLayoutEffect=()=>{};'}));
}}]});
const {MultiSelectFilter,matchesFilter,matchesAnyFilter,toggleFilterValue}=await import('../work/multi-select-filter-test.mjs');
const elements=node=>Array.isArray(node)?node.flatMap(elements):node?.props?[node,...elements(node.props.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node==null||typeof node==='boolean'?'':typeof node==='object'?text(node.props?.children):String(node);
function harness(t){
  const previous=globalThis.multiFilterHooks,slots=[];let cursor=0;
  const props={label:'Employee',allLabel:'All employees',ariaLabel:'Filter employees',value:[],options:[{value:'1',label:'Alia'},{value:'2',label:'Basma'},{value:'3',label:'Catherine',disabled:true}],onChange:values=>{props.value=values;}};
  globalThis.multiFilterHooks={
    useState(initial){const index=cursor++;if(!(index in slots))slots[index]=initial;return[slots[index],next=>{slots[index]=typeof next==='function'?next(slots[index]):next;}];},
    useRef(initial){const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];},
  };
  t.after(()=>{globalThis.multiFilterHooks=previous;});
  const nodes=()=>{cursor=0;return elements(MultiSelectFilter(props));};
  const trigger=()=>nodes().find(node=>node.props['aria-haspopup']==='dialog');
  const checkbox=name=>elements(nodes().find(node=>node.type==='label'&&text(node)===name)).find(node=>node.type==='input');
  const click=name=>nodes().find(node=>node.type==='button'&&text(node)===name).props.onClick();
  const find=query=>{const input=nodes().find(node=>node.type==='input'&&node.props.type==='search');input.props.onChange({currentTarget:{value:query}});};
  const search=()=>nodes().find(node=>node.type==='input'&&node.props.type==='search');
  const key=(key,target='trigger',overrides={})=>{
    const rendered=nodes();
    const button=rendered.find(node=>node.props['aria-haspopup']==='dialog');
    const input=rendered.find(node=>node.type==='input'&&node.props.type==='search');
    let focusCalls=0;
    const buttonElement={focus(){}},inputElement={focus(){focusCalls+=1;}};
    button.props.ref.current=buttonElement;input.props.ref.current=inputElement;
    const event={key,target:target==='trigger'?buttonElement:target==='search'?inputElement:{},ctrlKey:false,metaKey:false,altKey:false,nativeEvent:{isComposing:false},defaultPrevented:false,stopped:false,
      preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;},...overrides};
    rendered[0].props.onKeyDown(event);
    return {...event,focusCalls};
  };
  return {props,nodes,trigger,checkbox,click,find,search,key};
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

test('typing on a focused filter opens it and filters immediately without choosing a value',t=>{
  const view=harness(t);
  const typed=view.key('b');
  assert.equal(typed.defaultPrevented,true);assert.equal(typed.stopped,true);
  assert.equal(view.trigger().props['aria-expanded'],true);
  assert.equal(view.search().props.value,'b');
  assert.equal(view.checkbox('Alia'),undefined);assert.ok(view.checkbox('Basma'));
  assert.deepEqual(view.props.value,[],'Typing searches only; it must never select the first match');
  view.key('A');view.key('S');
  assert.equal(view.search().props.value,'bAS');assert.ok(view.checkbox('Basma'));
  view.checkbox('Basma').props.onChange();assert.deepEqual(view.props.value,['2']);
});

test('typing and deleting from option focus returns to search while preserving selections',t=>{
  const view=harness(t);view.trigger().props.onClick();view.checkbox('Alia').props.onChange();
  view.find('bas');
  const typed=view.key('m','option');
  assert.equal(typed.focusCalls,1);assert.equal(view.search().props.value,'basm');assert.ok(view.checkbox('Basma'));
  view.key('Backspace','option');assert.equal(view.search().props.value,'bas');
  view.key('Backspace','option');view.key('Backspace','option');view.key('Backspace','option');
  assert.equal(view.search().props.value,'');assert.equal(view.checkbox('Alia').props.checked,true);
  assert.deepEqual(view.props.value,['1']);
});

test('keyboard search respects disabled state, native editing, checkbox space and shortcuts',t=>{
  const view=harness(t);
  for(const overrides of [{ctrlKey:true},{metaKey:true},{altKey:true},{nativeEvent:{isComposing:true}},{defaultPrevented:true}]){
    view.key('a','trigger',overrides);assert.equal(view.trigger().props['aria-expanded'],false);assert.equal(view.search().props.value,'');
  }
  view.props.disabled=true;view.key('a');assert.equal(view.search().props.value,'');assert.equal(view.trigger().props['aria-expanded'],false);
  view.props.disabled=false;view.trigger().props.onClick();
  for(const [key,target] of [[' ','option'],['Enter','option'],['Tab','option'],['a','search'],['Backspace','search']]){
    const event=view.key(key,target);assert.equal(event.defaultPrevented,false,`${key} on ${target} retains its normal behavior`);
  }
  assert.equal(view.search().props.value,'');assert.deepEqual(view.props.value,[]);
});

test('arrow keys open search and reopening by typing replaces the previous query',t=>{
  const view=harness(t);view.key('ArrowDown');
  assert.equal(view.trigger().props['aria-expanded'],true);assert.equal(view.search().props.value,'');
  view.find('previous');view.nodes().find(node=>node.props['aria-label']==='Close Employee filter').props.onClick();
  view.key('b');assert.equal(view.search().props.value,'b');assert.ok(view.checkbox('Basma'));
  assert.deepEqual(view.props.value,[]);
});

test('Arabic and English keyboard queries use the shared normalized matcher',t=>{
  const view=harness(t);view.props.options=[{value:'1',label:'أَحْمَد علي'},{value:'2',label:'Éleve Owner'},{value:'3',label:'Sandy'}];
  view.key('ا');assert.ok(view.checkbox('أَحْمَد علي'));assert.equal(view.checkbox('Sandy'),undefined);
  view.key('ح','option');view.key('م','option');view.key('د','option');
  assert.equal(view.search().props.value,'احمد');assert.ok(view.checkbox('أَحْمَد علي'));
  view.find('ELEVE');assert.ok(view.checkbox('Éleve Owner'));assert.equal(view.checkbox('أَحْمَد علي'),undefined);
  assert.deepEqual(view.props.value,[]);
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
