# Keep CRM 0.3 events in CRM

Upgrade directly from 0.3 to 0.4.0-rc.3 or later. Skip rc.1 and rc.2 and
their standalone Event transfer instructions. Use the new CRM image for
`cli transfer-events retain` before running migrations.
A fresh database or a CRM without legacy event data needs no preparation.
A database already migrated past the old tables cannot recover rosters
from this command. Keep the original backup. If an external handover
was already verified, reconcile records and deliveries before proceeding.

## What changes

Each non-deleted event becomes one invitation-only event with one
bookable session, matching the old event-wide seat count. Its ID,
title, description, owner, dates, venue, HTTPS meeting link, roster,
contact links, waitlist order and attendance carry over. As in 0.3, a guest
marked as a no-show still counts toward the seat limit. A missing
owner needs an active administrator. A missing end defaults to one hour
after the start and an unlimited event gets 100,000 seats. Drafts with
registrations become completed events. Check these values and access
before resuming traffic.

The old public pages and private links expire. For a future published
session, verify the address on the roster and choose **Send private link**
once for each guest who needs one. This keeps the booking in place. Automatic reminders start off for these events.
The upgrade retires the old jobs, event-specific mailings, direct event
messages, webhooks, grants, custom fields and timeline entries. It never
replays mail. Review the export for agenda entries, archived events,
questions, answers, grants, schedules and invitation history. These
are **not** recreated in the new interface. Keep a restorable backup
for complete history. Ordinary contacts, forms, segments and mailings
remain in CRM.

## Offline upgrade

Rehearse with an isolated copy and a test mail server. Keep the old
image and matching keys. The export contains personal data. Use a new
private directory on encrypted storage, restrict access and follow the
backup retention policy.

1. Pause automatic updates and incoming traffic. Stop all CRM web and
   worker processes. Reconcile outstanding mail with the mail service.
   Back up the database and test recovery. Leave PostgreSQL running.
2. Select the new image in Compose. Run its CLI against the old database.

   ```sh
   umask 077
   mkdir -m 700 transfer
   docker compose run --rm --no-deps -T migrate cli transfer-events inventory
   docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" \
     -v "$PWD/transfer:/transfer" migrate sh -ec \
     'umask 077; set -C; cli transfer-events export > /transfer/events.json'
   ```

3. Review the counts and the export before proceeding. Stage the
   snapshot in the same database and run the migration.

   ```sh
   docker compose run --rm --no-deps -T migrate cli transfer-events retain
   docker compose run --rm --no-deps -T migrate
   ```

   If PostgreSQL reports `Transfer required`, ignore the older instruction
   about importing into standalone Event. Keep CRM stopped, check the
   backup and export, then run the two commands above. CRM 0.4.0-rc.3 may
   show only `Error details omitted` in the migration container. Check the
   PostgreSQL log for the reason before retrying.

   The migration verifies the frozen source under lock. A mismatch or
   a running legacy job aborts the transaction. Reconcile changes, make
   another backup and export, then stage again. The staging table is
   removed on success.

4. Check the [events](guide/events.md), guest counts, access, session
   capacities and waiting lists. Review unanswered invitations and
   outstanding messages individually. Restore necessary access and
   reminders. Start the new web and worker processes and reopen traffic.

## Rollback

Stop the new processes. Save any later writes and delivery results.
Restore the original database, matching keys and old image in isolation.
Reconcile writes, sent messages and uncertain deliveries before enabling
traffic or a queue. Never run the old image on the new schema.
