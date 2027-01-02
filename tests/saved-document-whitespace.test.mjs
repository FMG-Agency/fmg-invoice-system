import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {jsPDF} from 'jspdf';

test('saved invoice and quotation whitespace survives edit, reload, preview and PDF generation', async (t) => {
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  delete process.env.TURSO_AUTH_TOKEN;
  await mkdir('work', {recursive: true});
  await build({
    stdin: {contents: "export {GET as state, POST as save} from './app/api/state/route'; export {GET as pdf} from './app/api/pdf/[id]/route'; export {database} from './app/lib/database'; export {DocumentTablePreview} from './app/components/DocumentTablePreview'; export {DocumentPreview} from './app/components/FmgSystem'; export {itemLayout} from './app/lib/pdf';", resolveDir: process.cwd()},
    outfile: 'work/saved-document-whitespace-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
    plugins: [{name: 'isolated-document-whitespace', setup(builder) {
      builder.onLoad({filter: /[\\/]lib[\\/]pdf\.ts$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {itemLayout};`, loader: 'ts'}));
      builder.onLoad({filter: /FmgSystem\.tsx$/}, async ({path}) => ({contents: `${await readFile(path, 'utf8')}\nexport {DocumentPreview};`, loader: 'tsx'}));
      builder.onResolve({filter: /auth-server$/}, () => ({path: 'auth', namespace: 'fixture'}));
      builder.onResolve({filter: /^@vercel\/blob$/}, () => ({path: 'blob', namespace: 'fixture'}));
      builder.onResolve({filter: /document-notices$/}, () => ({path: 'notices', namespace: 'fixture'}));
      builder.onResolve({filter: /\.css$|^next\/image$/}, ({path}) => ({path: path.endsWith('.css') ? 'css' : 'image', namespace: 'fixture'}));
      builder.onLoad({filter: /.*/, namespace: 'fixture'}, ({path}) => ({resolveDir: process.cwd(), contents: path === 'auth'
        ? "export async function ensureAuthDatabase(){}; export async function getSession(){return {userId:991,username:'fixture',displayName:'Whitespace QA',roleLabel:'Administrator',isAdmin:true,permissions:[],clientId:null,employeeId:null};}; export async function requireAuth(){return null}; export async function requireAnyPermission(){return null}; export async function requirePermission(){return null};"
        : path === 'notices' ? 'export async function notifyDocumentCreated(){}'
          : path === 'css' ? 'export default {}'
            : path === 'image' ? "import {createElement} from 'react'; export default function Image({unoptimized,...props}){return createElement('img',props)}"
          : "export async function put(){return {url:'synthetic-only'}}; export async function get(){throw new Error('Saved PDF must render persisted data, not Blob')}; export async function del(){};"}));
    }}],
  });
  const app = await import('../work/saved-document-whitespace-test.mjs');
  for (const file of (await readdir('drizzle')).filter(file => file.endsWith('.sql')).sort()) {
    for (const sql of (await readFile(`drizzle/${file}`, 'utf8')).split('--> statement-breakpoint').filter(sql => sql.trim())) await app.database.prepare(sql).run();
  }
  await app.database.prepare("INSERT INTO auth_users(id,username,role_label,password_hash,password_salt,password_iterations,is_admin) VALUES(991,'whitespace-fixture','Administrator','fixture','fixture',1,1)").run();
  const request = body => new Request('https://fixture.test/api/state', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const call = async body => {const response = await app.save(request(body)); const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;};
  let state = await app.state(new Request('https://fixture.test/api/state')).then(response => response.json());
  state = await call({action: 'createClient', data: {name: 'Whitespace QA', companyName: 'Synthetic Client'}});
  const client = state.clients[0];
  const probe = new jsPDF({unit: 'mm'});
  const pdfTextCalls = [];
  const textCapture = ['initialized', function () {
    const originalText = this.text;
    this.text = function (...args) {pdfTextCalls.push(args); return originalText.apply(this, args);};
  }];
  jsPDF.API.events.push(textCapture);
  t.after(() => {const index = jsPDF.API.events.indexOf(textCapture); if (index >= 0) jsPDF.API.events.splice(index, 1);});
  for (const [filename, style] of [['arial.ttf', 'normal'], ['arial-bold.ttf', 'bold']]) {
    probe.addFileToVFS(filename, (await readFile(`public/${filename}`)).toString('base64'));
    probe.addFont(filename, 'FMGArial', style);
  }
  const item = {
    id: 'whitespace-item', date: '2026-12-24', description: 'First  service\n\nخدمة جديدة\nLast  line\n',
    qty: 1, unit: 'Per  item', unitPrice: 1000, kind: 'package', catalogId: null, bundleTotal: null, appliesTo: '',
    includedServices: ['First  detail', '', 'خدمة إضافية', 'Last detail '],
    inputs: ['Studio  camera', '', 'إضاءة إضافية', 'Last input '],
    outputs: ['10  photos', '', 'فيديو جديد', 'Last output '],
    formatting: {description: {marks: [{start: 0, end: 5, bold: true, fontSize: 9}]}, inputs: {align: 'right'}, outputs: {align: 'left'}},
  };
  for (const type of ['invoice', 'quotation']) for (const categoryName of ['Agency Fees', 'Media Guide']) {
    const category = state.categories.find(category => category.name === categoryName);
    assert.ok(category, categoryName);
    const media = categoryName === 'Media Guide';
    const draft = {type, companyKey: 'fmg', clientId: client.id, categoryId: category.id, date: '2026-12-24', validUntil: '2027-01-24', preparedBy: 'Whitespace QA', currency: 'EGP', project: 'Saved text verification', status: 'Draft', items: [structuredClone(item)], discount: 0, tax: 0, paymentTerms: 'First  payment\n\nFinal payment', notesExclusions: 'First  note\n\nملاحظة جديدة', pdfBase64: Buffer.from('Synthetic PDF upload placeholder').toString('base64')};
    const previousIds = new Set(state.documents.map(document => document.id));
    state = await call({action: 'saveDocument', data: draft});
    let saved = state.documents.find(document => !previousIds.has(document.id));
    assert.ok(saved);
    assert.deepEqual(saved.items, draft.items, 'Initial save must retain spaces, empty lines, and formatting offsets');
    const edited = {...draft, id: saved.id, items: [{...draft.items[0], description: `${draft.items[0].description}Saved edit`, outputs: [...draft.items[0].outputs, 'Updated  output']}]};
    state = await call({action: 'saveDocument', data: edited});
    const reloadedState = await app.state(new Request('https://fixture.test/api/state')).then(response => response.json());
    saved = reloadedState.documents.find(document => document.id === saved.id);
    assert.deepEqual(saved.items, edited.items, 'A fresh read after editing must preserve the exact table text');
    const stored = await app.database.prepare('SELECT * FROM documents WHERE id=?').bind(saved.id).first();
    assert.deepEqual(JSON.parse(stored.items_json), edited.items);

    const markup = renderToStaticMarkup(React.createElement(app.DocumentTablePreview, {items: saved.items, type, media, currency: 'EGP'}));
    const renderedText = markup.replace(/<[^>]+>/g, '');
    assert.match(markup, /white-space:pre-wrap/);
    assert.ok(renderedText.includes(edited.items[0].description), 'Preview must retain explicit spaces and blank lines after a saved edit');
    if (media) for (const field of ['inputs', 'outputs']) assert.ok(renderedText.includes(edited.items[0][field].join('\n')));
    if (!media && type === 'quotation') assert.ok(renderedText.includes(edited.items[0].includedServices.join('\n')));
    const preview = renderToStaticMarkup(React.createElement(app.DocumentPreview, {draft: saved, client, category, code: saved.generatedCode}));
    assert.equal(saved.paymentTerms, edited.paymentTerms, 'Saved payment terms remain intact even when invoices hide the section');
    assert.equal(saved.notesExclusions, edited.notesExclusions, 'Saved notes remain intact even when invoices hide the section');
    if (type === 'quotation') {
      assert.ok(preview.includes(`<span>${edited.paymentTerms}</span>`));
      assert.ok(preview.includes(`<span>${edited.notesExclusions}</span>`));
    } else {
      assert.ok(!preview.includes('PAYMENT &amp; NOTES'));
      assert.ok(!preview.includes(edited.paymentTerms));
      assert.ok(!preview.includes(edited.notesExclusions));
    }

    const widths = media ? type === 'invoice' ? [8, 35, 40, 39, 28, 32] : [39, 42, 41, 28, 32] : type === 'invoice' ? [10, 106, 15, 25, 26] : [10, 76, 18, 22, 26, 30];
    const layout = app.itemLayout(probe, saved, saved.items[0], 0, widths, media);
    const nameIndex = media && type === 'quotation' ? 0 : 1;
    const expectedNameLines = edited.items[0].description.split('\n');
    if (!media && type === 'quotation') expectedNameLines.push(...edited.items[0].includedServices);
    assert.deepEqual(layout.cells[nameIndex].lines, expectedNameLines, 'PDF layout must preserve words, repeated spaces and explicit blank lines');
    if (media) {
      assert.deepEqual(layout.cells[nameIndex + 1].lines, edited.items[0].inputs);
      assert.deepEqual(layout.cells[nameIndex + 2].lines, edited.items[0].outputs);
    }
    for (const download of [false, true]) {
      const captureStart = pdfTextCalls.length;
      const response = await app.pdf(new Request(`https://fixture.test/api/pdf/${saved.id}${download ? '?download=1' : ''}`), {params: Promise.resolve({id: String(saved.id)})});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/pdf');
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.ok(response.headers.get('content-disposition').startsWith(download ? 'attachment;' : 'inline;'));
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.equal(Buffer.from(bytes.slice(0, 4)).toString(), '%PDF');
      const renderedCalls = pdfTextCalls.slice(captureStart);
      if (type === 'invoice') {
        for (const heading of ['PAYMENT & NOTES  /', 'PAYMENT TERMS', 'NOTES / EXCLUSIONS']) {
          assert.ok(!renderedCalls.some(args => args[0] === heading), `${heading} must not render in invoice preview or download`);
        }
      }
      for (const start of ['First  payment', 'First  note']) {
        const call = renderedCalls.find(args => typeof args[0] === 'string' && args[0].startsWith(start));
        if (type === 'invoice') {
          assert.equal(call, undefined, 'Saved invoice payment and note text must not render');
          continue;
        }
        assert.ok(call, `The saved ${start} block must be rendered`);
        assert.ok(call[0].includes('\n\n'), 'PDF notes must retain an explicit blank line');
        assert.equal(call[1], 59);
        assert.equal(call[3].align, 'left', 'Mixed Arabic/English notes must start inside their value cell');
        assert.equal(call[3].maxWidth, 134);
      }
      const afterRendering = await app.database.prepare('SELECT * FROM documents WHERE id=?').bind(saved.id).first();
      assert.deepEqual(afterRendering, stored, `${download ? 'Downloading' : 'Previewing'} must not change stored document data, amounts or terms`);
      if (!download) await writeFile(`work/saved-whitespace-${type}-${media ? 'media' : 'agency'}.pdf`, bytes);
    }
    await writeFile(`work/saved-whitespace-${type}-${media ? 'media' : 'agency'}.html`, preview);
  }
});
