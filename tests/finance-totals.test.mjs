import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

await mkdir('work/finance-totals-test', { recursive: true });
await build({ entryPoints: ['app/lib/finance-totals.ts'], outfile: 'work/finance-totals-test/totals.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { summarizeTreasuryEntries, summarizeStatementEntries } = await import('../work/finance-totals-test/totals.mjs');
await build({ entryPoints: ['app/lib/finance-reports.ts'], outfile: 'work/finance-totals-test/reports.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { clientStatementReport, treasuryReport } = await import('../work/finance-totals-test/reports.mjs');

test('treasury totals follow the filtered subset and preserve signed reversals without adding balances', () => {
  const rows = Object.freeze([
    Object.freeze({ kind: 'income', amountCents: 12550, method: 'InstaPay', balanceCents: 900000 }),
    Object.freeze({ kind: 'income', amountCents: -2550, method: 'InstaPay', balanceCents: 800000 }),
    Object.freeze({ kind: 'expense', amountCents: 4000, method: 'InstaPay', balanceCents: 700000 }),
    Object.freeze({ kind: 'expense', amountCents: -1500, method: 'InstaPay', balanceCents: 600000 }),
    Object.freeze({ kind: 'income', amountCents: 999999, method: 'نقدي', balanceCents: 500000 }),
  ]);
  assert.deepEqual(summarizeTreasuryEntries(rows.filter(row => row.method === 'InstaPay')), {
    count: 4, incomeCents: 10000, expenseCents: 2500, netCents: 7500,
  });
  assert.deepEqual(summarizeTreasuryEntries(rows.filter(row => row.kind === 'expense' && row.amountCents < 0)), {
    count: 1, incomeCents: 0, expenseCents: -1500, netCents: 1500,
  });
});

test('statement totals exclude opening rows and keep negative debit and credit adjustments', () => {
  const rows = Object.freeze([
    Object.freeze({ isOpening: true, debitCents: 90000, creditCents: 40000, balanceCents: 50000 }),
    Object.freeze({ isOpening: false, debitCents: 50000, creditCents: 0, balanceCents: 100000 }),
    Object.freeze({ debitCents: -5000, creditCents: 0, balanceCents: 95000 }),
    Object.freeze({ debitCents: 0, creditCents: 10000, balanceCents: 85000 }),
    Object.freeze({ debitCents: 0, creditCents: -2500, balanceCents: 87500 }),
  ]);
  assert.deepEqual(summarizeStatementEntries(rows), { count: 4, debitCents: 45000, creditCents: 7500, netCents: 37500 });
  assert.deepEqual(summarizeStatementEntries(rows.filter(row => row.creditCents !== 0)), { count: 2, debitCents: 0, creditCents: 7500, netCents: -7500 });
});

test('empty filters and opening-only results return zero movement totals', () => {
  assert.deepEqual(summarizeTreasuryEntries([]), { count: 0, incomeCents: 0, expenseCents: 0, netCents: 0 });
  assert.deepEqual(summarizeStatementEntries([]), { count: 0, debitCents: 0, creditCents: 0, netCents: 0 });
  assert.deepEqual(summarizeStatementEntries([{ isOpening: true, debitCents: 400000, creditCents: 0 }]), { count: 0, debitCents: 0, creditCents: 0, netCents: 0 });
});

test('statement totals use caller currency and period scope without including another ledger', () => {
  const rows = [
    { currency: 'EGP', month: '2026-12', debitCents: 12345, creditCents: 2345 },
    { currency: 'USD', month: '2026-12', debitCents: 900000, creditCents: 0 },
    { currency: 'EGP', month: '2026-11', debitCents: 800000, creditCents: 0 },
  ];
  assert.deepEqual(summarizeStatementEntries(rows.filter(row => row.currency === 'EGP' && row.month === '2026-12')), {
    count: 1, debitCents: 12345, creditCents: 2345, netCents: 10000,
  });
});

test('exports separate visible net movements from actual full-period closing balances', () => {
  const entries = [{ id: 'refund', kind: 'expense', amountCents: -1500, date: '2026-12-20', description: 'Expense refund', balanceCents: 98700 }];
  const state = { month: '2026-12', openingSet: true, openingCents: 50000, incomeCents: 100000, expenseCents: 51300, closingCents: 98700, entries, clients: [] };
  const treasury = treasuryReport(state, entries, 'December 2026', 'Refund only');
  assert.equal(treasury.summary.find(row => row.label === 'صافي الحركات الظاهرة').value, 15);
  assert.equal(treasury.rows.length, 3);
  assert.equal(treasury.rows.at(-1).balance, 987);
  assert.equal(treasury.summary.find(row => row.label === 'رصيد آخر الشهر كاملًا').value, 987);

  const account = { clientId: 9, name: 'Fixture', openingCents: 50000, balanceCents: 98700 };
  const opening = { isOpening: true, debitCents: 50000, creditCents: 0, balanceCents: 50000 };
  const payment = { isOpening: false, debitCents: 0, creditCents: -2550, balanceCents: 98700 };
  const statement = clientStatementReport(account, [opening, payment], { year: 2026, currency: 'EGP', periodLabel: 'December 2026' });
  assert.equal(statement.summary.find(row => row.label === 'Net (Shown Transactions)').value, 25.5);
  assert.equal(statement.rows.length, 2);
  assert.equal(statement.summary.find(row => row.label === 'Closing Balance (Full Period)').value, 987);
});
