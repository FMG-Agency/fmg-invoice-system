# Monthly Agency Fees

- Enabled from **24 December 2026**, using Cairo dates. No historical catch-up before this date or before a client's enrollment.
- Finance account profiles are authoritative for active status, payment schedule, company and monthly fee (EGP). Monthly budget plans and client-portal status do not replace those values.
- Only active clients with a positive monthly fee and an explicit monthly payment day are enrolled. Project-only, inactive, zero-fee and unspecified schedules are skipped.
- **Day 25 pays the next service month.** First due batch: 25 December 2026, for January 2027. Other payment days pay their current month. Days 29–31 clamp to the month's final day when needed.
- A daily Vercel job `/api/cron/monthly-fees` checks invoices at `0 3 * * *` UTC. The existing trash job stays unchanged. Existing `CRON_SECRET` authentication is retained; no additional hosting or secrets are required. Failed cycles are retried on later runs.
- A persistent unique client/service-month cycle is recorded in the same transaction as invoice creation and allocation of the current AF serial. Repeated or concurrent runs do not create duplicate invoices or consume additional numbers. Trash deletion does not remove the cycle record or recreate the invoice.
- Existing Agency Fees invoices are checked for their service month, including prior-month day-25 invoices. A matching legacy invoice is recorded as existing and left unchanged; it is not posted automatically.
- Generated documents say `Monthly Fees - <month> <year>`, use the account's price and include the payment group/due date. Existing PDF rendering works from the saved document data.
- Automatic preparation never posts a debit. Only an administrator's **Send To** action does that. Legacy internal status fields remain for accounting compatibility, without invoice status selectors.
- Changes to a client's price, payment schedule, company, active state or start date affect future cycles from the date the change is observed. Already prepared invoices remain editable through the invoice editor; changing the profile does not silently rewrite them.

Regression coverage: `tests/monthly-fee-invoices.test.mjs`, `tests/invoice-ledger-send.test.mjs`, `tests/client-ledger.test.mjs`.
