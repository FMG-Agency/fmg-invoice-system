# Task reminders

External scheduling via cron-job.org is authorized. The application stays on
Vercel Hobby and uses the existing Turso database and VAPID subscriptions.
TASK_REMINDER_SECRET is a dedicated Production secret, separate from CRON_SECRET.
Do not reveal it or reuse it for any other endpoint.

Scheduler configuration (pending account sign-in and creation):
- URL: https://fmg-invoice-system.vercel.app/api/cron/task-reminders
- Method: GET; every minute; timezone Africa/Cairo
- Authorization header: Bearer <TASK_REMINDER_SECRET>
- Disable saved response bodies; enable failure/automatic-disable alerts.
- Verify successful HTTP 200 in execution history before calling it active.
- Never change the existing trash cron or VAPID keys.

Stages relative to deadline: -60, -30, -15, -5, 0, +15, +30, +60 minutes.
Cairo timezone conversion handles daylight saving. Ordinary and monthly tasks
are included. Each assignee stops receiving reminders after submitting their
own part. Inactive users and submitted tasks are excluded. Receipts prevent
repeat notifications, even after users clear their inbox. Deadline/revision
changes start a new cycle. Late runs send only the latest applicable stage;
the last stage expires after five minutes. Bell entries are durable; Push is
best-effort and requires device permission.

Run npm test for isolated in-memory validation without contacting production.
