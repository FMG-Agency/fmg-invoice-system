# Task reminders

Implementation is prepared but NOT scheduled. Current Vercel team is on Hobby.
A minute-frequency cron requires Vercel Pro or Enterprise. Do not enable a daily
cron or browser polling as a replacement: neither delivers the requested timing.

After the owner upgrades the existing team:
1. Confirm a Production CRON_SECRET exists without displaying its value. Reuse it.
   If missing, configure a strong generated secret for the cron endpoint only;
   never change the VAPID keys.
2. Add { "path": "/api/cron/task-reminders", "schedule": "* * * * *" }
   to the existing vercel.json crons array, retaining the trash job.
3. Run npm test, deploy to the existing Vercel Production project and verify cron
   registration and authorized execution. Do not create fake production tasks.

Stages relative to the deadline: -60, -30, -15, -5, 0, +15, +30, +60 minutes.
Cairo local deadlines are converted using the existing timezone-aware helper.
Each assignee is checked independently; submitted parts and inactive users are
excluded. Ordinary and monthly tasks are both supported. Changes of deadline or
revision start a new reminder cycle. Receipts and bell notifications are persisted
atomically. Push uses existing configured subscriptions and VAPID settings.
If a run is delayed, only the latest applicable stage is sent, avoiding a burst of
old reminders. The final stage expires after five minutes. Push is best-effort;
a persisted bell notification is retained even if device delivery fails.

Validation uses only an isolated in-memory database and mocked push transport:
node --test tests/task-reminders.test.mjs
