import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
test('text selections preserve surrounding styles and support overlapping edits',async()=>{
 await mkdir('work',{recursive:true});await build({entryPoints:['app/lib/document-text.ts'],outfile:'work/document-text-test.mjs',bundle:true,platform:'node',format:'esm'});
 const {formatSelection,textRuns}=await import('../work/document-text-test.mjs');
 const text='Normal bold ending';let style={fontSize:8};
 style=formatSelection(text,style,7,11,{bold:true,fontSize:16});
 assert.deepEqual(textRuns(text,style).map(({text,fontSize,bold})=>({text,fontSize,bold})),[{text:'Normal ',fontSize:8,bold:false},{text:'bold',fontSize:16,bold:true},{text:' ending',fontSize:8,bold:false}]);
 style=formatSelection(text,style,9,13,{bold:false});
 const runs=textRuns(text,style);assert.equal(runs.map(r=>r.text).join(''),text);assert.equal(runs.find(r=>r.start<=9&&r.end>9).bold,false);assert.equal(runs.find(r=>r.start<=7&&r.end>7).bold,true);
 style=formatSelection(text,style,0,0,{fontSize:12});assert.ok(textRuns(text,style).every(r=>r.fontSize===12));
});

test('Media add-ons follow their exact bundle and totals use live quantities and prices',async()=>{
 await build({entryPoints:['app/lib/media-bundles.ts'],outfile:'work/media-bundles-test.mjs',bundle:true,platform:'node',format:'esm'});
 const {mediaBundleGroups}=await import('../work/media-bundles-test.mjs');
 const a={id:'a',kind:'package',description:'G1',unit:'Unit',qty:2,unitPrice:100},b={...a,id:'b',qty:1};
 const addon={id:'extra',kind:'addon',parentBundleId:'b',description:'Video',qty:3,unitPrice:50,bundleTotal:99999,appliesTo:'G1'};
 const groups=mediaBundleGroups([a,b,addon]);assert.deepEqual(groups.map(g=>g.total),[200,250]);assert.deepEqual(groups[1].items.map(i=>i.id),['b','extra']);assert.equal(groups.flatMap(g=>g.items).length,3);
 assert.equal(mediaBundleGroups([a,{...addon,parentBundleId:undefined}])[0].total,350);
 assert.equal(mediaBundleGroups([a,b,{...addon,parentBundleId:undefined}]).length,3,'Ambiguous old add-ons must not be silently assigned');
 assert.equal(mediaBundleGroups([a,{...addon,parentBundleId:'a'}, {...addon,id:'extra2',parentBundleId:'a',unitPrice:20}])[0].total,410);
 assert.equal(mediaBundleGroups([{...b,description:'Renamed'},addon])[0].total,250);
});



import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
test('Media bundle totals span all add-on rows in invoice and quotation previews',async()=>{
 await build({entryPoints:['app/components/DocumentTablePreview.tsx'],outfile:'work/merged-preview.mjs',bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic'});
 const {DocumentTablePreview}=await import('../work/merged-preview.mjs');
 const base={id:'bundle',kind:'package',description:'G1',unit:'Unit',qty:2,unitPrice:100,includedServices:[],inputs:['Model'],outputs:['Videos']};
 const items=[base,{...base,id:'addon1',kind:'addon',qty:3,unitPrice:50},{...base,id:'addon2',kind:'addon',qty:1,unitPrice:25}];
 for(const type of ['invoice','quotation']){
  const html=renderToStaticMarkup(React.createElement(DocumentTablePreview,{items,type,media:true,currency:'EGP'}));
  assert.equal((html.match(/rowSpan="3"/gi)||[]).length,type==='invoice'?2:1);
  assert.match(html,/merged-bundle-total[^]*375/);
  assert.equal((html.match(/<tr/g)||[]).length,4);
  const later=renderToStaticMarkup(React.createElement(DocumentTablePreview,{items,type,media:true,currency:'EGP',groupNumber:2,showHeader:false}));
  assert.doesNotMatch(later,/<thead/);
  if(type==='invoice')assert.match(later,/merged-bundle-number[^]*?>2<\/span>/);
  const regular=renderToStaticMarkup(React.createElement(DocumentTablePreview,{items,type,media:false,currency:'EGP'}));
  assert.doesNotMatch(regular,/rowSpan=/i);
 }
});

