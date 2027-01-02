import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('work', {recursive:true});
await build({
  entryPoints:['app/components/ProductArrivals.tsx'], outfile:'work/product-arrival-selection-test.mjs',
  bundle:true, platform:'node', format:'esm', packages:'external', jsx:'automatic',
  plugins:[{name:'arrival-form-hooks',setup(builder){
    builder.onResolve({filter:/^react$/},()=>({path:'hooks',namespace:'arrival-test'}));
    builder.onResolve({filter:/\.module\.css$/},()=>({path:'styles',namespace:'arrival-test'}));
    builder.onLoad({filter:/.*/,namespace:'arrival-test'},({path})=>({contents:path==='styles'?'export default {};':
      'export const useState=initial=>globalThis.arrivalSelectionHooks.useState(initial);export const useRef=initial=>({current:initial});export const useEffect=()=>{};'}));
  }}],
});
const {ProductArrivals}=await import('../work/product-arrival-selection-test.mjs');
const rows=[1,2].map(id=>({id,title:`Product ${id}`,quantity:1,album_url:'',notes:'',status:'new',created_at:'2027-01-02 10:00:00',updated_at:'2027-01-02 10:00:00'}));
function elements(node){return Array.isArray(node)?node.flatMap(elements):node?.props?[node,...elements(node.props.children)]:[];}
function harness(t){
  const originalFetch=globalThis.fetch, originalHooks=globalThis.arrivalSelectionHooks;
  const state=[], requests=[]; let cursor=0, loadingNext=false;
  globalThis.arrivalSelectionHooks={useState(initial){
    const index=cursor++;
    if(!(index in state)){
      let value=typeof initial==='function'?initial():initial;
      if(Array.isArray(value)){value=structuredClone(rows);loadingNext=true;}
      else if(loadingNext){value=false;loadingNext=false;}
      state[index]=value;
    }
    return [state[index],next=>{state[index]=typeof next==='function'?next(state[index]):next;}];
  }};
  globalThis.fetch=(url,init)=>new Promise((resolve,reject)=>requests.push({url,init,resolve,reject}));
  t.after(()=>{globalThis.fetch=originalFetch;globalThis.arrivalSelectionHooks=originalHooks;});
  const render=()=>{cursor=0;return ProductArrivals({});};
  const selects=()=>elements(render()).filter(node=>node.type==='select');
  const choose=(index,value)=>{const target={value};const pending=selects()[index].props.onChange({target,currentTarget:target});target.value='new';return pending;};
  return {selects,choose,requests,render};
}

test('product status stays on the first choice while saving, then keeps the server result',async t=>{
  const view=harness(t);
  for(const status of ['seen','scheduled','photographed']){
    const pending=view.choose(0,status);
    assert.equal(view.selects()[0].props.value,status);
    assert.equal(view.selects()[0].props.disabled,true);
    assert.equal(view.selects()[1].props.value,'new','Other products keep their own status');
    const request=view.requests.at(-1);
    assert.equal(request.url,'/api/product-arrivals');assert.equal(request.init.method,'PATCH');
    assert.deepEqual(JSON.parse(request.init.body),{action:'status',id:1,status});
    request.resolve(Response.json({arrivals:rows.map(row=>({...row,status:row.id===1?status:row.status}))}));
    await pending;
    assert.equal(view.selects()[0].props.value,status);
    assert.equal(view.selects()[0].props.disabled,false);
  }
  assert.equal(view.requests.length,3,'One choice sends one request');
});

for(const networkFailure of [false,true])test(`product status restores the saved value on ${networkFailure?'network':'server'} failure`,async t=>{
  const view=harness(t), pending=view.choose(1,'scheduled');
  assert.equal(view.selects()[1].props.value,'scheduled');
  if(networkFailure)view.requests[0].reject(new Error('Connection lost'));
  else view.requests[0].resolve(Response.json({error:'Save failed'},{status:500}));
  await pending;
  assert.equal(view.selects()[1].props.value,'new');
  assert.equal(view.selects()[1].props.disabled,false);
  const alert=elements(view.render()).find(node=>node.props.role==='alert');
  assert.equal(alert.props.children,networkFailure?'Connection lost':'Save failed');
  assert.equal(view.requests.length,1);
});
