# Task reminders

External scheduling via cron-job.org is authorized. The application stays on
Vercel Hobby and uses the existing Turso database and VAPID subscriptions.
TASK_REMINDER_SECRET is a dedicated Production secret, separate from CRON_SECRET.
Do not reveal it or reuse it for any other endpoint.

Scheduler configuration (enabled 2026-12-02):
- Provider job ID: 8992139 (FMG task deadline reminders)
- History: https://console.cron-job.org/jobs/8992139/history
- First automatic run: 2026-12-02 13:21:13 Africa/Cairo, HTTP 200, duration 1.39s (13.85s scheduling jitter).
- Provider test run: HTTP 200, 2.5 seconds, no reminders due at test time.
- URL: https://fmg-invoice-system.vercel.app/api/cron/task-reminders
- Method: GET; every minute; timezone Africa/Cairo
- Authorization header: Bearer <TASK_REMINDER_SECRET>
- Disable saved response bodies; enable failure/automatic-disable alerts.
- Verify successful HTTP 200 in execution history before calling it active.
- Never change the existing trash cron or VAPID keys.

From 2026-12-24 the same authenticated minute pulse also checks monthly invoice
billing after 13:00 Africa/Cairo. A persistent daily lease/completion prevents
duplicate work. Billing errors are isolated from task-reminder delivery, and
the existing URL, external schedule and secret remain unchanged. See
`monthly-fee-invoices.md` for the billing schedule and notifications.

Stages relative to deadline: -60, -30, -15, -5, 0, +15, +30, +60 minutes.
Cairo timezone conversion handles daylight saving. Ordinary and monthly tasks
are included. Each assignee stops receiving reminders after submitting their
own part. Inactive users and submitted tasks are excluded. Receipts prevent
repeat notifications, even after users clear their inbox. Deadline/revision
changes start a new cycle. Late runs send only the latest applicable stage;
the last stage expires after five minutes. Bell entries are durable; Push is
best-effort and requires device permission.

Run npm test for isolated in-memory validation without contacting production.
