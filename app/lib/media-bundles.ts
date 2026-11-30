import type {LineItem} from '../types';
export function mediaBundleGroups(items:LineItem[]){
 const bundles=items.filter(i=>i.kind==='package');
 const groups=items.filter(i=>i.kind!=='addon').map(item=>({id:item.id,bundle:item,items:[item]}));
 for(const addon of items.filter(i=>i.kind==='addon')){
  const matches=addon.parentBundleId?bundles.filter(b=>b.id===addon.parentBundleId):addon.appliesTo?bundles.filter(b=>b.description.trim().toLowerCase()===addon.appliesTo.trim().toLowerCase()):bundles.length===1?bundles:[];
  const group=matches.length===1?groups.find(g=>g.id===matches[0].id):undefined;
  if(group)group.items.push(addon);else groups.push({id:addon.id,bundle:addon,items:[addon]});
 }
 return groups.map(g=>({...g,total:g.items.reduce((n,i)=>n+i.qty*i.unitPrice,0)}));
}
