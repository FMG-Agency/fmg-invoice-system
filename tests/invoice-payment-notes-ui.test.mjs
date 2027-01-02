import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

await mkdir('work', {recursive: true});
await build({
  stdin: {contents: "export {DocumentEditor, DocumentPreview, draftFor} from './app/components/FmgSystem';", resolveDir: process.cwd()},
  outfile: 'work/invoice-payment-notes-ui-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{name: 'invoice-payment-notes-ui', setup(builder) {
    builder.onLoad({filter: /FmgSystem\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {DocumentEditor, DocumentPreview, draftFor};`, loader: 'tsx'}));
    builder.onResolve({filter: /^react$/}, ({namespace}) => namespace === 'invoice-notes-fixture'
      ? {path: 'react', external: true} : {path: 'hooks', namespace: 'invoice-notes-fixture'});
    builder.onResolve({filter: /\.css$|^next\/image$/}, ({path}) => ({path: path.endsWith('.css') ? 'css' : 'image', namespace: 'invoice-notes-fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'invoice-notes-fixture'}, ({path}) => ({contents: path === 'css' ? 'export default {};'
      : path === 'image' ? 'export default function Image(){return null;}'
        : `export * from 'react'; export {default} from 'react';
           export const useState = initial => globalThis.invoiceNotesHooks.useState(initial);
           export const useId = () => 'invoice-notes-fixture';
           export const useEffect = () => {};`}));
  }}],
});
const {DocumentEditor, DocumentPreview, draftFor} = await import('../work/invoice-payment-notes-ui-test.mjs');

const settings = {preparedBy: 'Fixture author', defaultCurrency: 'EGP', defaultPaymentTerms: 'Default quotation payment terms'};
const client = {id: 1, name: 'Fixture brand', companyName: 'Fixture brand', ownerName: 'Fixture owner', phone: '000', email: ''};
const categories = [{id: 1, name: 'Agency Fees', prefix: 'AF', counter: 10}, {id: 2, name: 'Media Guide', prefix: 'MG', counter: 20}];
function savedDraft(type, companyKey = 'fmg', categoryId = 1) {
  return {
    ...draftFor(type, settings, companyKey), id: 41, generatedCode: 'Fixture-AF0041',
    clientId: client.id, categoryId, date: '2027-01-02', validUntil: '2027-01-16',
    preparedBy: 'Historical author', project: 'Historical project',
    paymentTerms: 'Legacy payment terms that must never appear on invoices',
    notesExclusions: 'Legacy private notes that must never appear on invoices',
    items: [{id: 'fixture-item', date: '2027-01-02', description: 'Fixture service', qty: 2, unit: 'Service', unitPrice: 500, includedServices: [], inputs: ['Fixture input'], outputs: ['Fixture output'], kind: categoryId === 2 ? 'package' : 'custom', catalogId: null, appliesTo: '', bundleTotal: null}],
    discount: 100, tax: 50,
  };
}
const render = draft => renderToStaticMarkup(createElement(DocumentPreview, {draft, client, category: categories.find(item => item.id === draft.categoryId), code: draft.generatedCode || 'Fixture'}));
function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node?.props) return [];
  return [node, ...elements(node.props.children)];
}
function editor(type, editing = null) {
  const slots = [], queue = [];
  let cursor = 0;
  const hooks = {useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], next => queue.push(() => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;})];
  }};
  const props = {type, companyKey: editing?.companyKey || 'fmg', state: {settings, clients: [client], categories, quotationCatalog: []}, editing, busy: false,
    mutate() {throw new Error('UI tests never save documents');}, onDone() {}, onDirtyChange() {}, showToast() {}, openWorkOrder() {}};
  const nodes = () => {cursor = 0; globalThis.invoiceNotesHooks = hooks; return elements(DocumentEditor(props));};
  return {nodes, field: label => nodes().find(node => node.props.label === label),
    draft: () => nodes().find(node => node.type === DocumentPreview).props.draft,
    flush() {while (queue.length) queue.shift()();},
  };
}

test('new invoice defaults omit payment terms while quotations keep the configured default', () => {
  const invoice = draftFor('invoice', settings, 'fmg');
  const quotation = draftFor('quotation', settings, 'fmg');
  assert.equal(invoice.paymentTerms, '');
  assert.equal(invoice.notesExclusions, '');
  assert.equal(quotation.paymentTerms, settings.defaultPaymentTerms);
  assert.equal(quotation.notesExclusions, '');
  for (const draft of [invoice, quotation]) {
    assert.equal(draft.preparedBy, settings.preparedBy);
    assert.equal(draft.currency, settings.defaultCurrency);
    assert.equal(draft.status, 'Draft');
  }
});

for (const company of ['fmg', 'digital_empire']) {
  for (const categoryId of [1, 2]) {
    test(`${company} category ${categoryId}: historical invoice preview removes the whole notes section and preserves totals/metadata`, () => {
      const draft = savedDraft('invoice', company, categoryId);
      const original = structuredClone(draft);
      const html = render(draft);
      assert.doesNotMatch(html, /paper-payment-notes|PAYMENT TERMS|NOTES \/ EXCLUSIONS|Legacy payment terms|Legacy private notes/);
      assert.match(html, /GRAND TOTAL <b>950 EGP<\/b>/);
      assert.match(html, /Historical author/);
      assert.match(html, /Fixture service/);
      assert.deepEqual(draft, original, 'Rendering does not rewrite historical content or financial values');
    });
  }
}

test('quotation preview retains payment terms and notes, including the original empty-value placeholders', () => {
  for (const company of ['fmg', 'digital_empire']) {
    const draft = savedDraft('quotation', company);
    const html = render(draft);
    assert.match(html, /paper-payment-notes/);
    assert.match(html, /PAYMENT TERMS/);
    assert.match(html, /NOTES \/ EXCLUSIONS/);
    assert.match(html, /Legacy payment terms/);
    assert.match(html, /Legacy private notes/);
    const blank = render({...draft, paymentTerms: '', notesExclusions: ''});
    assert.match(blank, /PAYMENT TERMS<\/b><span>—<\/span>/);
    assert.match(blank, /NOTES \/ EXCLUSIONS<\/b><span>—<\/span>/);
  }
});

test('new and saved invoice editors omit both fields, retaining old metadata and a single aligned totals card', () => {
  for (const editing of [null, savedDraft('invoice')]) {
    const form = editor('invoice', editing);
    assert.equal(form.field('Payment terms'), undefined);
    assert.equal(form.field('Notes / exclusions'), undefined);
    assert.equal(form.nodes().some(node => node.props.className === 'document-notes'), false);
    const bottom = form.nodes().find(node => String(node.props.className).split(' ').includes('document-bottom'));
    assert.match(bottom.props.className, /document-bottom-invoice/);
    assert.equal(elements(bottom).filter(node => node.props.className === 'totals-card').length, 1);
    assert.equal(form.draft().paymentTerms, editing?.paymentTerms || '');
    assert.equal(form.draft().notesExclusions, editing?.notesExclusions || '');
    if (editing) {
      assert.equal(form.draft().id, editing.id);
      assert.equal(form.draft().generatedCode, editing.generatedCode);
      assert.equal(form.draft().discount, editing.discount);
      assert.equal(form.draft().tax, editing.tax);
    }
  }
});

test('quotation editor retains editable payment terms and notes without invoice-only layout', () => {
  const form = editor('quotation', savedDraft('quotation'));
  const terms = elements(form.field('Payment terms')).find(node => node.type === 'input');
  const notes = elements(form.field('Notes / exclusions')).find(node => node.type === 'textarea');
  assert.ok(terms);
  assert.ok(notes);
  terms.props.onChange({target: {value: 'Updated quotation terms'}});
  notes.props.onChange({target: {value: 'Updated quotation notes'}});
  form.flush();
  assert.equal(form.draft().paymentTerms, 'Updated quotation terms');
  assert.equal(form.draft().notesExclusions, 'Updated quotation notes');
  assert.equal(form.nodes().some(node => String(node.props.className).split(' ').includes('document-bottom-invoice')), false);
});
