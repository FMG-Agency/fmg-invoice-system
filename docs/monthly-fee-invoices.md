# Monthly Agency Fees

- Enabled from **24 December 2026**, using Cairo dates. No historical catch-up before this date or before a client's enrollment.
- Finance account profiles are authoritative for active status, payment schedule, company and monthly fee (EGP). Monthly budget plans and client-portal status do not replace those values.
- Only active clients with a positive monthly fee and an explicit monthly payment day are enrolled. Project-only, inactive, zero-fee and unspecified schedules are skipped.
- **Day 25 pays the next service month.** First due batch: 25 December 2026, for January 2027. Other payment days pay their current month. Days 29–31 clamp to the month's final day when needed.
- Invoices are prepared at **13:00 Africa/Cairo** on their due date. The existing authenticated minute pulse at `/api/cron/task-reminders` calls the time-gated billing scheduler alongside reminders. Its URL, external schedule, credentials and reminder behavior stay unchanged. Cairo's IANA timezone handles daylight saving automatically. Late invocations after 13:00 can recover a missed run, but never bill early.
- The Vercel daily job `/api/cron/monthly-fees` at `0 11 * * *` UTC is a fallback, using its existing `CRON_SECRET`. It passes through the same Cairo time gate and persistent daily completion/lease. The trash job stays unchanged. No new hosting or secrets are required.
- Every new monthly invoice gets a durable administrator notification in **Doc**, with its client, amount, service month and invoice link. A per-client/month/admin receipt prevents duplicate bell entries, including after Clear. Pending push attempts use bounded retries; the device still needs notification permission. Failed bell persistence is retried from saved billing cycles.
- A persistent unique client/service-month cycle is recorded in the same transaction as invoice creation and allocation of the current AF serial. Repeated or concurrent runs do not create duplicate invoices or consume additional numbers. Trash deletion does not remove the cycle record or recreate the invoice.
- Existing Agency Fees invoices are checked for their service month, including prior-month day-25 invoices. A matching legacy invoice is recorded as existing and left unchanged; it is not posted automatically.
- Generated documents say `Monthly Fees - <month> <year>`, use the account's price and include the payment group/due date. Existing PDF rendering works from the saved document data.
- Automatic preparation never posts a debit. Only an administrator's **Send To** action does that. Legacy internal status fields remain for accounting compatibility, without invoice status selectors.
- Changes to a client's price, payment schedule, company, active state or start date affect future cycles from the date the change is observed. Already prepared invoices remain editable through the invoice editor; changing the profile does not silently rewrite them.

Regression coverage: `tests/monthly-fee-invoices.test.mjs`, `tests/monthly-fee-scheduler.test.mjs`, `tests/monthly-fee-notices.test.mjs`, `tests/invoice-ledger-send.test.mjs`, `tests/client-ledger.test.mjs`.
