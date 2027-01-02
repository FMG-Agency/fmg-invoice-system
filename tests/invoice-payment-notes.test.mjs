import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {jsPDF} from 'jspdf';

await mkdir('work/invoice-payment-notes', {recursive: true});
await build({entryPoints: ['app/lib/pdf.ts'], outfile: 'work/invoice-payment-notes/renderer.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external'});
const {generateDocumentPdf} = await import('../work/invoice-payment-notes/renderer.mjs');
const fonts = {
  regularFont: (await readFile('public/arial.ttf')).toString('base64'),
  boldFont: (await readFile('public/arial-bold.ttf')).toString('base64'),
};
const client = {name: 'Synthetic Client', companyName: 'Synthetic Brand', ownerName: 'QA Contact', email: 'qa@example.test', phone: '01000000000'};
const category = {name: 'Agency Fees', footerText1: 'Thank you for your partnership.', footerText2: 'FMG Agency - Superheroes who create'};
const item = {id: 'package', date: '2027-01-02', description: 'Monthly creative package', qty: 1, unit: 'Bundle', unitPrice: 30000, kind: 'package', catalogId: null, includedServices: ['Creative planning', 'Content design'], inputs: ['Creative direction', 'Production team'], outputs: ['12 designs', '4 edited videos'], appliesTo: '', bundleTotal: null};
const base = {companyKey: 'fmg', clientId: 1, categoryId: 1, date: '2027-01-02', validUntil: '2027-02-02', preparedBy: 'FMG QA', currency: 'EGP', project: 'Synthetic PDF review', status: 'Draft', discount: 0, tax: 0, paymentTerms: '', notesExclusions: '', items: [item]};
const sectionHeadings = ['PAYMENT & NOTES  /', 'PAYMENT TERMS', 'NOTES / EXCLUSIONS'];

async function render(draft, documentCategory, assets) {
  const calls = [];
  const capture = ['initialized', function () {
    const original = this.text;
    this.text = function (...args) {
      calls.push({page: this.internal.getCurrentPageInfo().pageNumber, args: structuredClone(args)});
      return original.apply(this, args);
    };
  }];
  jsPDF.API.events.push(capture);
  try {
    const pdf = await generateDocumentPdf(draft, client, documentCategory, 'QA-0001', assets);
    return {pdf, calls, texts: calls.map(call => call.args[0])};
  } finally {
    jsPDF.API.events.splice(jsPDF.API.events.indexOf(capture), 1);
  }
}

for (const companyKey of ['fmg', 'digital_empire']) {
  const assets = {...fonts, logo: `data:image/png;base64,${(await readFile(`public/${companyKey === 'fmg' ? 'fmg' : 'digital-empire'}-logo-pdf.png`)).toString('base64')}`};

  test(`${companyKey}: invoices omit legacy Payment & Notes content without reserving space or changing totals`, async () => {
    for (const name of ['Agency Fees', 'Media Guide']) {
      const blankDraft = {...base, type: 'invoice', companyKey};
      const legacyDraft = {...blankDraft, paymentTerms: 'LEGACY PAYMENT SECRET\n'.repeat(60), notesExclusions: 'LEGACY INVOICE NOTE\n'.repeat(60)};
      const original = structuredClone(legacyDraft);
      const blank = await render(blankDraft, {...category, name}, assets);
      const legacy = await render(legacyDraft, {...category, name}, assets);
      assert.deepEqual(legacyDraft, original, 'Rendering must not alter stored terms or invoice data');
      assert.equal(legacy.pdf.getNumberOfPages(), 1, 'Hidden long invoice notes must not add a page');
      assert.equal(legacy.pdf.getNumberOfPages(), blank.pdf.getNumberOfPages());
      assert.deepEqual(legacy.calls, blank.calls, 'Legacy invoice notes must not change any rendered text, amounts or coordinates');
      for (const heading of sectionHeadings) assert.ok(!legacy.texts.includes(heading), heading);
      assert.ok(!legacy.texts.some(text => typeof text === 'string' && /LEGACY PAYMENT|LEGACY INVOICE/.test(text)));
      assert.ok(legacy.texts.includes('GRAND TOTAL'));
      const signatures = companyKey === 'fmg'
        ? ['Executive Director', 'Name: Fady Maged', 'Finance Director', 'Name: Rafik Ezzat']
        : ['AUTHORIZED BY', 'The Digital Empire', 'CLIENT ACKNOWLEDGEMENT', 'Name: __________________'];
      for (const signature of signatures) assert.ok(legacy.texts.includes(signature), `Preserve signature: ${signature}`);
      await writeFile(`work/invoice-payment-notes/${companyKey}-invoice-${name === 'Media Guide' ? 'media' : 'agency'}.pdf`, new Uint8Array(legacy.pdf.output('arraybuffer')));
    }
  });

  test(`${companyKey}: quotations keep payment terms, notes and acceptance content`, async () => {
    const draft = {...base, type: 'quotation', companyKey, paymentTerms: '50%  on approval\n\n50% upon delivery', notesExclusions: 'Two  revisions included\n\nAdditional work quoted separately'};
    for (const name of ['Agency Fees', 'Media Guide']) {
      const result = await render(draft, {...category, name}, assets);
      for (const heading of sectionHeadings) assert.ok(result.texts.includes(heading), heading);
      assert.ok(result.texts.includes(draft.paymentTerms));
      assert.ok(result.texts.includes(draft.notesExclusions));
      assert.ok(result.texts.includes('TERMS & ACCEPTANCE  /'));
      assert.equal(result.pdf.getNumberOfPages(), 1);
      await writeFile(`work/invoice-payment-notes/${companyKey}-quotation-${name === 'Media Guide' ? 'media' : 'agency'}.pdf`, new Uint8Array(result.pdf.output('arraybuffer')));
    }
  });

  test(`${companyKey}: blank quotations keep existing payment defaults`, async () => {
    const result = await render({...base, type: 'quotation', companyKey}, category, assets);
    for (const heading of sectionHeadings) assert.ok(result.texts.includes(heading), heading);
    assert.ok(result.texts.includes('50% advance payment • 50% upon completion'));
    const noteLabelIndex = result.texts.indexOf('NOTES / EXCLUSIONS');
    assert.equal(result.texts[noteLabelIndex + 1], '—');
  });
}
