import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive:true});
await build({stdin:{contents:"export {SelectSearch} from './app/components/SelectSearch'; export * from './app/lib/select-search';",resolveDir:process.cwd()},outfile:'work/select-search-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic',plugins:[{name:'native-select-search-fixture',setup(builder){
  builder.onResolve({filter:/^react$|^react-dom$|\.module\.css$/},({path})=>({path,namespace:'select-search-fixture'}));
  builder.onLoad({filter:/.*/,namespace:'select-search-fixture'},({path})=>({contents:path.endsWith('.css')?'export default {};':path==='react-dom'?'export const createPortal=(children,host)=>({props:{children},host});':`
    export const useState=initial=>globalThis.selectSearchHooks.useState(initial);
    export const useRef=initial=>globalThis.selectSearchHooks.useRef(initial);
    export const useId=()=> 'select-search-fixture';
    export const useEffect=(callback,deps)=>globalThis.selectSearchHooks.useEffect(callback,deps);
    export const useLayoutEffect=(callback,deps)=>globalThis.selectSearchHooks.useEffect(callback,deps);`}));
}}]});
const {SelectSearch,matchesOptionSearch,normalizeOptionSearch}=await import('../work/select-search-test.mjs');
const elements=node=>Array.isArray(node)?node.flatMap(elements):node?.props?[node,...elements(node.props.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node==null||typeof node==='boolean'?'':typeof node==='object'?text(node.props?.children):String(node);

function harness(t,options={}) {
  const originals=new Map();
  const replace=(name,value)=>{originals.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});};
  const listeners=()=>({events:new Map(),addEventListener(type,callback){if(!this.events.has(type))this.events.set(type,new Set());this.events.get(type).add(callback);},removeEventListener(type,callback){this.events.get(type)?.delete(callback);},emit(type,event){for(const callback of [...this.events.get(type)||[]])callback(event);}});
  const doc=listeners(),win={...listeners(),innerWidth:1000,innerHeight:800};
  class Element extends EventTarget {
    constructor(tag='div'){super();this.tag=tag;this.attrs=new Map();this.dataset={};this.style={};this.children=[];this.parentElement=null;this.isConnected=true;this.disabled=false;this.hidden=false;this.inert=false;this.scrollHeight=300;this.rect={left:20,right:260,top:100,bottom:142,width:240,height:42};}
    getAttribute(name){return this.attrs.get(name)??null;}
    setAttribute(name,value){this.attrs.set(name,String(value));}
    removeAttribute(name){this.attrs.delete(name);}
    appendChild(node){this.children.push(node);node.parentElement=this;return node;}
    remove(){this.isConnected=false;if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(child=>child!==this);}
    contains(node){for(let current=node;current;current=current.parentElement)if(current===this)return true;return false;}
    matches(selector){return selector.split(',').some(part=>part===':disabled'?this.disabled:part==='optgroup:disabled'?this.tag==='optgroup'&&this.disabled:part==='optgroup[hidden]'?this.tag==='optgroup'&&this.hidden:part===':popover-open'?Boolean(this.popoverOpen):false);}
    closest(selector){for(let node=this;node;node=node.parentElement)if(selector.includes('[hidden]')&&node.hidden||selector.includes('[inert]')&&node.inert||selector.includes('[data-native-select="true"]')&&node.dataset.nativeSelect==='true')return node;return null;}
    getClientRects(){return this.hidden?[]:[this.rect];}
    getBoundingClientRect(){return this.rect;}
    focus(){doc.activeElement=this;doc.emit('focusin',{target:this});}
    showPopover(){this.popoverOpen=true;}
    hidePopover(){this.popoverOpen=false;}
    setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
    querySelector(){return {scrollIntoView(){}};}
  }
  class Group extends Element {constructor(label,disabled=false,hidden=false){super('optgroup');this.label=label;this.disabled=disabled;this.hidden=hidden;}}
  class Select extends Element {
    constructor(){super('select');this.multiple=false;this.size=0;this.title='';this.name='';this.labels=[];this.options=[];this.selectedIndex=0;this.dispatched=[];this.setAttribute('aria-label','Employee');}
    get value(){return this.options[this.selectedIndex]?.value??'';}
    set value(value){this.selectedIndex=this.options.findIndex(option=>option.value===String(value));}
    dispatchEvent(event){this.dispatched.push({type:event.type,value:this.value,index:this.selectedIndex});return super.dispatchEvent(event);}
  }
  class Observer {constructor(callback){this.callback=callback;this.targets=[];observers.push(this);}observe(target){this.targets.push(target);}disconnect(){this.disconnected=true;}}
  const observers=[];
  doc.documentElement=new Element('html');doc.createElement=tag=>new Element(tag);doc.getElementById=()=>null;
  const parent=new Element();doc.documentElement.appendChild(parent);
  const select=new Select();parent.appendChild(select);
  const option=(value,label,extras={})=>({value:String(value),label,hidden:false,disabled:false,parentElement:select,...extras});
  select.options=(options.options||[option('','Choose employee'),option('1','Hana Ahmed'),option('2','Sandy Magdy'),option('3','Sara Sameh')]);
  for(const row of select.options)row.parentElement??=select;
  for(const [name,value] of Object.entries({document:doc,window:win,Node:Element,HTMLSelectElement:Select,HTMLOptGroupElement:Group,MutationObserver:Observer,ResizeObserver:Observer,getComputedStyle:()=>({zoom:'1',direction:'ltr'})}))replace(name,value);
  const slots=[],effectSlots=[],pending=[];let cursor=0;
  replace('selectSearchHooks',{
    useState(initial){const index=cursor++;if(!(index in slots))slots[index]=initial;return [slots[index],next=>{slots[index]=typeof next==='function'?next(slots[index]):next;}];},
    useRef(initial){const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];},
    useEffect(callback,deps){const index=cursor++;const previous=effectSlots[index];if(!previous||!deps||deps.some((value,i)=>value!==previous.deps[i])){pending.push(()=>{previous?.cleanup?.();effectSlots[index]={deps,cleanup:callback()};});}},
  });
  function nodes(){cursor=0;const output=SelectSearch();const result=elements(output);if(output?.host){for(const node of result){if(!node.props.ref)continue;const ref=node.props.ref;if(!ref.current)ref.current=new Element(node.type);const target=ref.current;target.value=node.props.value;target.role=node.props.role;target.parentElement=output.host;}}while(pending.length)pending.shift()();return result;}
  function emit(type,target=select,extras={}){const event={target,key:'',button:0,detail:1,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;},...extras};doc.emit(type,event);return event;}
  const open=(initial='')=>{if(initial)emit('keydown',select,{key:initial});else emit('pointerdown');return nodes();};
  const input=()=>nodes().find(node=>node.type==='input'&&node.props.role==='combobox');
  const visible=()=>nodes().filter(node=>node.props.role==='option');
  const find=query=>input().props.onChange({currentTarget:{value:query}});
  const choose=label=>{const row=visible().find(node=>text(node)===label);assert.ok(row,`Visible choice ${label}`);row.props.onClick();nodes();};
  const key=(key,extras={})=>{const event={key,ctrlKey:false,metaKey:false,altKey:false,nativeEvent:{isComposing:false},preventDefault(){this.prevented=true;},stopPropagation(){},...extras};input().props.onKeyDown(event);nodes();return event;};
  nodes();
  t.after(()=>{for(const slot of effectSlots)slot?.cleanup?.();for(const [name,descriptor] of originals)descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name];});
  return {doc,win,select,parent,option,Group,nodes,open,emit,input,visible,find,choose,key,observers};
}

test('opening and typing preserve the native value until an explicit first-click choice',t=>{
  const view=harness(t);view.select.value='1';view.select.setAttribute('aria-controls','original-control');
  const received=[];for(const type of ['input','change'])view.select.addEventListener(type,event=>received.push({type,target:event.target,value:event.target.value,bubbles:event.bubbles}));
  view.open('s');assert.equal(view.select.value,'1');assert.deepEqual(view.select.dispatched,[]);
  assert.deepEqual(view.visible().map(text),['Choose employee','Sandy Magdy','Sara Sameh']);
  view.find('sara');assert.equal(view.select.value,'1');
  view.choose('Sara Sameh');assert.equal(view.select.value,'3');
  assert.deepEqual(received.map(({type,value,bubbles})=>({type,value,bubbles})),[{type:'input',value:'3',bubbles:true},{type:'change',value:'3',bubbles:true}]);
  assert.ok(received.every(event=>event.target===view.select),'Both events must target the original control, not a replacement');
  assert.equal(view.doc.activeElement,view.select);assert.equal(view.nodes().length,0);
  assert.equal(view.select.getAttribute('aria-controls'),'original-control');assert.equal(view.select.getAttribute('aria-expanded'),null);
});

test('disabled controls, hidden panes, listboxes and explicit native controls are left untouched',t=>{
  const view=harness(t);
  for(const [property,value] of [['disabled',true],['multiple',true],['size',3]]){view.select[property]=value;const event=view.emit('pointerdown');assert.equal(event.defaultPrevented,false);assert.equal(view.nodes().length,0);view.select[property]=property==='size'?0:false;}
  for(const property of ['hidden','inert']){view.parent[property]=true;const event=view.emit('keydown',view.select,{key:'s'});assert.equal(event.defaultPrevented,false);assert.equal(view.nodes().length,0);view.parent[property]=false;}
  view.parent.dataset.nativeSelect='true';assert.equal(view.emit('pointerdown').defaultPrevented,false);assert.equal(view.nodes().length,0);
  assert.deepEqual(view.select.dispatched,[]);
});

test('hidden choices are excluded and disabled choices cannot be selected even after a stale render',t=>{
  const view=harness(t);const hiddenGroup=new view.Group('Hidden group',false,true);const disabledGroup=new view.Group('Unavailable',true);
  view.select.options.push(view.option('4','Hidden person',{hidden:true}),view.option('5','Hidden group person',{parentElement:hiddenGroup}),view.option('6','Disabled person',{disabled:true}),view.option('7','Disabled group person',{parentElement:disabledGroup}));
  view.open();const labels=view.visible().map(text);
  assert.ok(!labels.includes('Hidden person'));assert.ok(!labels.includes('Hidden group person'));
  for(const label of ['Disabled person','Disabled group person']){const choice=view.visible().find(node=>text(node)===label);assert.equal(choice.props.disabled,true);choice.props.onClick();assert.equal(view.select.value,'');}
  const previous=view.visible().find(node=>text(node)==='Sandy Magdy');view.select.options[2].disabled=true;previous.props.onClick();assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
  view.find('does not exist');assert.equal(view.visible().length,0);assert.ok(view.nodes().some(node=>node.props.role==='status'&&text(node)==='No matching options.'));
  view.key('Enter');assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
});

test('an option that becomes hidden or belongs to a newly hidden group rejects stale clicks',t=>{
  const view=harness(t);const group=new view.Group('Account managers');
  view.select.appendChild(group);view.select.options[1].parentElement=group;
  view.open();const stale=view.visible().find(node=>text(node)==='Hana Ahmed');assert.ok(stale);
  view.select.options[1].hidden=true;stale.props.onClick();assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
  view.select.options[1].hidden=false;group.hidden=true;stale.props.onClick();assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
  group.hidden=false;group.disabled=true;stale.props.onClick();assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
  group.disabled=false;stale.props.onClick();assert.equal(view.select.value,'1');assert.equal(view.select.dispatched.filter(event=>event.type==='change').length,1);
});

test('reordered or replaced live options cannot turn a stale click into a different selection',t=>{
  const view=harness(t);view.open();const stale=view.visible().find(node=>text(node)==='Hana Ahmed');
  const original=view.select.options[1];view.select.options[1]=view.option('9','Another person');
  stale.props.onClick();assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
  view.select.options[1]=view.select.options[2];view.select.options[2]=original;
  stale.props.onClick();assert.equal(view.select.value,'');assert.deepEqual(view.select.dispatched,[]);
  const sourceObserver=view.observers.find(observer=>observer.targets.includes(view.select)&&observer.targets.length===1);
  sourceObserver.callback();view.choose('Hana Ahmed');assert.equal(view.select.value,'1');assert.equal(view.select.selectedIndex,2);
  assert.deepEqual(view.select.dispatched.map(event=>event.type),['input','change']);
});

test('Escape and Tab close without changing values, while shortcuts and composition retain normal behavior',t=>{
  const view=harness(t);view.select.value='2';
  for(const extras of [{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true}]){const event=view.emit('keydown',view.select,{key:'h',...extras});assert.equal(event.defaultPrevented,false);assert.equal(view.nodes().length,0);}
  view.open('h');const escape={key:'Escape',preventDefault(){this.prevented=true;},stopPropagation(){}};view.win.emit('keydown',escape);view.nodes();assert.equal(escape.prevented,true);assert.equal(view.select.value,'2');assert.equal(view.doc.activeElement,view.select);
  view.open();view.find('hana');const tab=view.key('Tab');assert.equal(tab.prevented,undefined);assert.equal(view.nodes().length,0);assert.equal(view.select.value,'2');assert.deepEqual(view.select.dispatched,[]);
});

test('an action picker reset to its placeholder can choose the same option twice',t=>{
  const view=harness(t);const chosen=[];view.select.addEventListener('change',event=>{chosen.push(event.target.value);event.target.value='';});
  view.open('h');view.choose('Hana Ahmed');assert.equal(view.select.value,'');
  view.open('h');view.choose('Hana Ahmed');assert.deepEqual(chosen,['1','1']);assert.equal(view.select.value,'');
  assert.deepEqual(view.select.dispatched.map(event=>event.type),['input','change','input','change']);
});

test('arrow navigation and Enter choose only an enabled filtered option',t=>{
  const view=harness(t);view.select.options[2].disabled=true;view.open('s');
  view.key('ArrowDown');assert.equal(view.select.value,'');view.key('Enter');assert.equal(view.select.value,'3');
  assert.equal(view.select.dispatched.filter(event=>event.type==='change').length,1);
});

test('options changing while open are refreshed and disabling the source safely closes the menu',t=>{
  const view=harness(t);view.open();
  const sourceObserver=view.observers.find(observer=>observer.targets.includes(view.select)&&observer.targets.length===1);
  view.select.options.push(view.option('4','Yara'));sourceObserver.callback();assert.ok(view.visible().some(node=>text(node)==='Yara'));
  view.select.disabled=true;sourceObserver.callback();assert.equal(view.nodes().length,0);assert.deepEqual(view.select.dispatched,[]);
});

test('clicking another dropdown replaces the open session without its previous outside listener closing it',t=>{
  const view=harness(t);view.select.value='1';view.open();
  const second=new view.select.constructor();second.setAttribute('aria-label','Client');view.parent.appendChild(second);
  second.options=[view.option('','Choose client',{parentElement:second}),view.option('eleve','Eleve',{parentElement:second})];
  view.emit('pointerdown',second);view.nodes();assert.equal(view.input().props['aria-label'],'Search Client');
  assert.equal(view.select.value,'1');assert.equal(second.value,'');
  view.choose('Eleve');assert.equal(second.value,'eleve');assert.equal(view.select.value,'1');
  assert.deepEqual(view.select.dispatched,[]);assert.deepEqual(second.dispatched.map(event=>event.type),['input','change']);
});

test('search handles Arabic vowels, tatweel, English accents and multiple terms without editing labels',()=>{
  const label='أَحْمَد مـاجد';assert.equal(matchesOptionSearch(label,'احمد ماجد'),true);assert.equal(matchesOptionSearch(label,'ماجد احمد'),true);assert.equal(label,'أَحْمَد مـاجد');
  assert.equal(matchesOptionSearch('Éleve Jewellery','ELEVE jewel'),true);assert.equal(matchesOptionSearch('Hana Ahmed','sandy'),false);assert.equal(matchesOptionSearch('Any value',' \t '),true);assert.equal(normalizeOptionSearch('  SARA  '),'sara');
});
