import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

test('invoice archive uses account posting rather than invoice lifecycle labels, while quotations retain their states', async()=>{
  await mkdir('work',{recursive:true});
  await build({stdin:{contents:"export * from './app/lib/document-archive';export * from './app/components/InvoiceSendAction';",resolveDir:process.cwd()},outfile:'work/invoice-send-ui-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic',loader:{'.css':'empty'}});
  const {documentArchiveState,documentArchiveFilters,InvoiceSendAction}=await import('../work/invoice-send-ui-test.mjs');
  const doc={id:10,generatedCode:'Fixture-AF0010',type:'invoice',clientName:'Client A',companyName:'Brand A',currency:'EGP',total:30000,status:'Sent',ledgerPosted:false,ledgerExcluded:true,ledgerVersion:'fixture'};
  assert.equal(documentArchiveState(doc),'ledger-pending','An excluded legacy Sent invoice is not a posted debit');
  assert.equal(documentArchiveState({...doc,ledgerPosted:true}),'ledger-posted');
  assert.equal(documentArchiveState({...doc,type:'quotation',status:'Approved'}),'Approved');
  assert.equal(documentArchiveState({...doc,deletedAt:'2026-12-23'}),'Deleted');
  assert.deepEqual(documentArchiveFilters('invoice').map(option=>option.value),['ledger-pending','ledger-posted','Deleted']);
  assert.ok(documentArchiveFilters('quotation').every(option=>!option.value.startsWith('ledger-')));
  const render=(document=doc,canSend=true,disabled=false)=>renderToStaticMarkup(React.createElement(InvoiceSendAction,{document,canSend,disabled,onSend:async()=>{},onError:()=>{}}));
  const pending=render();
  assert.match(pending,/Send To Brand A/);assert.match(pending,/30,000.00 EGP/);assert.match(pending,/Excluded from imported balances/);assert.doesNotMatch(pending,/<select/);
  const posted=render({...doc,ledgerPosted:true});
  assert.match(posted,/In client account/);assert.doesNotMatch(posted,/<button/);
  assert.doesNotMatch(render(doc,false),/<button/,'Read-only invoice viewers cannot send');
  assert.match(render(doc,false),/Only an administrator can send invoices/);
  assert.match(render(doc,true,true),/disabled=""/,'An in-flight mutation disables Send To');
});
