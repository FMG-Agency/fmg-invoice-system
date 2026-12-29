import type { ClientLedgerEntry } from "./client-ledger-types";
import type { TreasuryEntry } from "./treasury";

/** Pass only the displayed rows, already scoped to one currency and period. */
export function summarizeTreasuryEntries(entries: readonly Pick<TreasuryEntry, "kind" | "amountCents">[]) {
  let incomeCents = 0, expenseCents = 0;
  for (const entry of entries) {
    if (entry.kind === "income") incomeCents += entry.amountCents;
    else expenseCents += entry.amountCents;
  }
  return { count: entries.length, incomeCents, expenseCents, netCents: incomeCents - expenseCents };
}

/** Opening and running balances are not movements and must never be added to these totals. */
export function summarizeStatementEntries(entries: readonly (Pick<ClientLedgerEntry, "debitCents" | "creditCents"> & { isOpening?: boolean })[]) {
  let count = 0, debitCents = 0, creditCents = 0;
  for (const entry of entries) {
    if (entry.isOpening) continue;
    count += 1;
    debitCents += entry.debitCents;
    creditCents += entry.creditCents;
  }
  return { count, debitCents, creditCents, netCents: debitCents - creditCents };
}
