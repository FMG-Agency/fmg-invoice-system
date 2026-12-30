# Talent accounts

Finance → Talent Accounts is an independent statement for people in Talent & Crew.
Photographers, videographers, and models share the same directory identities; no
duplicate people or login accounts are created. The reference workbook is used
for layout and accounting direction only. Historical workbook data is not imported.

## Record a shoot and payment

1. Add/select the person in Talent & Crew, then select that saved person in the
   work order's production resources.
2. Open their Account statement, or Finance → Talent Accounts. Under linked work
   orders, enter the **agreed talent fee**. This is independent of the price charged
   to the client. A missing fee stays marked for review and contributes no debt
   until confirmed; a confirmed zero fee is distinct from an unknown fee.
3. Record a payment with its date, description, method, and optional work-order
   allocation. Payments are recorded in this section only; they do not post to
   Treasury, client accounts, invoices, or invoice settlement.
4. Use the statement's date filters and search, then export the visible statement
   as PDF or Excel using the established FMG export styling.

Names entered manually in old work orders appear under resources needing a link.
Select the correct directory person explicitly. Similar names are not merged or
matched automatically. If the person does not exist, add them in Talent & Crew.

## Statement calculation

- Debit: payments or advances paid to the person.
- Credit: agreed shoot fees owed to the person.
- Balance = opening + Debit − Credit.
- Negative balance: FMG owes the person. Positive balance: an advance remains with
  the person. Zero: settled.
- Signed adjustments support fee reversals and payment corrections.
- Opening entries and transactions before the selected period contribute to the
  period opening balance. Visible transaction totals exclude opening entries.
- Filtering text does not rewrite running balances or the full-period closing
  balance; visible totals are labelled separately.

## Link integrity and permissions

Work-order numbers may be reused after deletion. A separate immutable `ledger_uid`
and resource-row identity prevent an old fee or payment attaching to a new order
with the same display number. Restoring the actual work order preserves its link.
Deleting a work order/removing a resource excludes that source fee, while recorded
payments remain available with their original reference. Changing the person on a
resource requires fee review for the new person.
The superseded person's agreement remains in their removed-source history for
review, without contributing to their current balance.

Agreed-fee edits validate both the saved fee version and the current source
snapshot. Manual movement updates/deletes are version-guarded; repeated creates
use an idempotency key. Deleted manual entries use the existing seven-day Trash.
Directory deletion does not erase recorded talent payment history.

The page and API require internal Finance access. Client accounts cannot access
it. Account view is read-only, and mutation requests validate their origin.
Existing Production access alone does not grant access to financial statements.

Run the crew-ledger, identity, and workspace-tab tests against isolated databases.
Do not use `.env.local` for tests; it points at Production.
