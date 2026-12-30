import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

let reports;
before(async () => {
  const result = await build({ entryPoints: ['app/lib/crew-ledger-reports.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
  reports = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
});

const account = { crewId: 1, name: 'مصور تجريبي', category: 'photographer', modelGroup: '', active: true, archived: false, openingCents: -140000, debitCents: 20000, creditCents: -5000, balanceCents: -115000, workOrderCount: 1, unpricedCount: 0 };
const entry = (changes = {}) => ({ key: 'manual:1', id: 1, crewId: 1, date: '2026-12-10', category: 'تسوية', description: 'تصوير منتجات\nملاحظة محفوظة', reference: 'PAY-01', paymentMethod: 'نقدي', debitCents: 20000, creditCents: 0, balanceCents: -120000, isOpening: false, source: 'manual', editable: true, version: 1, kind: 'payment', side: 'debit', amountCents: 20000, assignmentKey: 'order:photo', orderId: 7, orderCode: 'WO-0007', sourceActive: true, ...changes });
const assignment = (changes = {}) => ({ key: 'order:photo', orderId: 7, orderUid: 'order', orderCode: 'WO-0007', workDate: '2026-12-10', clientName: 'عميل', resourceName: 'مصور', category: 'photographer', crewId: 1, feeCents: 100000, description: '', version: 1, sourceVersion: 'source-1', sourceActive: true, ...changes });

test('overview exports only shown accounts with English LTR headings and unchanged user text', () => {
  const report = reports.crewAccountsReport([account], 'December 2026');
  assert.equal(report.direction, 'ltr');
  assert.equal(report.language, 'en');
  assert.equal(report.rows[0].name, account.name);
  assert.equal(report.rows[0].balance, -1150);
  assert.equal(report.rows[0].position, 'Due to talent');
  assert.deepEqual(report.summary.map(item => item.value), [-1400, 200, -50, -1150]);
  assert.equal(reports.crewBalanceLabel(0), 'Settled');
  assert.equal(reports.crewBalanceLabel(100), 'Advance with talent');
});

test('statement excludes opening entries from movement totals and retains full closing balance', () => {
  const rows = [entry({ isOpening: true, kind: 'opening', side: 'credit', debitCents: 0, creditCents: 140000, amountCents: 140000, balanceCents: -140000 }), entry(), entry({ key: 'manual:2', creditCents: -5000, debitCents: 0, balanceCents: -115000, amountCents: -5000, side: 'credit', kind: 'adjustment' })];
  const report = reports.crewStatementReport(account, rows, 'December 2026');
  assert.equal(report.rows[0].debit, null);
  assert.equal(report.rows[0].credit, null);
  assert.deepEqual(report.summary.map(item => item.value), [-1400, 200, -50, -1150]);
  assert.match(report.subtitle, /2 movements shown/);
  assert.equal(report.rows[1].description, rows[1].description);
  assert.equal(report.rows[1].reference, 'WO-0007 / PAY-01');
  assert.equal(report.rows[1].method, 'نقدي');
});

test('filtered statement exports visible sums while preserving full-period closing and running balances', () => {
  const report = reports.crewStatementReport(account, [entry({ creditCents: -5000, debitCents: 0, balanceCents: -115000, amountCents: -5000, side: 'credit' })], 'December 2026');
  assert.deepEqual(report.summary.map(item => item.value), [-1400, 0, -50, -1150]);
  assert.equal(report.rows[0].credit, -50);
  assert.equal(report.rows[0].balance, -1150);
  assert.match(report.footer, /including movements hidden by search/);
});

test('work-order export distinguishes zero confirmed, unknown, unlinked and removed fees', () => {
  const rows = [assignment(), assignment({ key: 'zero', feeCents: 0 }), assignment({ key: 'unknown', feeCents: null }), assignment({ key: 'unlinked', crewId: null, feeCents: 300000 }), assignment({ key: 'removed', feeCents: 200000, sourceActive: false })];
  const report = reports.crewWorkOrdersReport(rows, '2026');
  assert.deepEqual(report.summary.map(item => item.value), [1000, 2]);
  assert.equal(report.rows[1].fee, 0);
  assert.equal(report.rows[1].status, 'Confirmed');
  assert.equal(report.rows[2].fee, null);
  assert.equal(report.rows[2].status, 'Fee not set');
  assert.equal(report.rows[3].status, 'Needs a directory link');
  assert.equal(report.rows[4].status, 'Removed from source');
});

test('empty accounts and empty filtered exports have zero totals without invented records', () => {
  const overview = reports.crewAccountsReport([], '2026');
  assert.deepEqual(overview.rows, []);
  assert.deepEqual(overview.summary.map(item => item.value), [0, 0, 0, 0]);
  const statement = reports.crewStatementReport(account, [], '2026');
  assert.deepEqual(statement.rows, []);
  assert.deepEqual(statement.summary.map(item => item.value), [-1400, 0, 0, -1150]);
});

test('statement prints an identical work-order reference once', () => {
  const report = reports.crewStatementReport(account, [entry({ reference: 'WO-0007' })], '2026');
  assert.equal(report.rows[0].reference, 'WO-0007');
});
