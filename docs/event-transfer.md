# Transfer existing events before upgrading CRM

Meldgrove Event takes over registration, check-in and event email. This is a
one-time, offline transfer. A new CRM or one with no event data migrates
without a receipt. A populated installation refuses the upgrade until CRM
verifies the import. The ordinary full export cannot authorize this change.

## Prepare and rehearse

1. Save a restorable CRM backup, the old release and its encryption and
   authentication keys. Test recovery in isolation. Keep keys separate from
   data. Turn off automatic updates for the maintenance window.
2. Run the new image's operator command against a **copy** of the old
   database. Keep workers stopped, delivery disabled and both test apps
   isolated from real email and outside services. Follow the steps below.
3. Review the counts, redirects, ownership and team restrictions on the copy.
   Exercise registration, check-in, undo, cancellation and one reminder per
   recipient with a test mail server. Keep one owner of each delivery.

The [integration test](../apps/server/src/cli/transfer-events.int.test.ts)
also rehearses a populated upgrade on a separate temporary database. It
creates the old tables, seeds a synthetic workshop, multiple participation
states, grants, schedules, mail jobs and unrelated data, and checks refusal
and rollback before allowing a matching receipt. Run it with the local
development PostgreSQL using
`npm run test:integration --workspace @crm/server -- transfer-events.int.test.ts`.

## Cut over once

1. Pause incoming traffic, stop every old web and worker process, wait for
   in-flight jobs and reconcile uncertain deliveries with the mail service.
   Keep the database running. Back it up again. Do not start Event delivery
   or allow registrations on either system yet.
2. Select the new CRM image in Compose. Run its CLI before the migration.
   Export into a new private directory on encrypted storage. The shell
   redirects output **inside** the container to keep participant data out
   of container logs. The directory must be writable by the selected user.

   ```sh
   umask 077
   mkdir -m 700 transfer
   docker compose run --rm --no-deps -T migrate cli transfer-events inventory
   docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" \
     -v "$PWD/transfer:/transfer" migrate sh -ec \
     'umask 077; set -C; cli transfer-events export > /transfer/events.json'
   ```

3. Import the original file into [Meldgrove Event](https://github.com/meldgrove/event)
   with delivery disabled. Follow the [activation steps](https://github.com/meldgrove/event/blob/main/docs/transfer.md). Keep Event's ID mapping, final activation receipt
   and the original private file for recovery. Reconcile all counts, including
   hidden or deleted events, archived questions and inactive participants.
   Confirm that access only narrows until an administrator explicitly maps
   ownership, roles and audiences. Check waitlist order and seat counts.
4. Review event mailings, direct messages, invitations and webhook deliveries
   separately from ordinary mailings. Match pending, sent and uncertain
   messages by source IDs. Recreate only outstanding deliveries in Event,
   respecting suppression and cancellation. Never replay a queue blindly.
5. Only the receipt from `activate-crm` confirms the handover. Copy that receipt to `transfer/receipt.json`. These commands verify the
   current data, then run the irreversible migration.

   ```sh
   docker compose run --rm --no-deps -T migrate cli transfer-events verify < transfer/receipt.json
   docker compose run --rm --no-deps -T migrate
   ```

   Verification stores only a digest. The migration locks the source tables
   and recalculates it in the transaction that removes the data. A mismatch
   or locked job stops that transaction. Investigate, reconcile any later
   writes and repeat the transfer from a new final export. Do not edit the
   receipt. Keep both systems stopped until the checks succeed.

6. Configure the reverse proxy from the reviewed ID map. Redirect only
   public GET paths for approved, published slugs and the public index if
   enabled. Handle the calendar download separately. Never redirect a
   registration POST, a private confirmation or management link, or its
   query string. Return a generic expired-link page for those old links.
   Reissue private links from Event after checking the recipient.
7. Start the new CRM. Check forms and ordinary mailings. Enable Event
   registration and delivery only after the old CRM queue is retired.
   Import confirmed check-ins through the attendance connection and approve
   each audience, displayed title and contact match. Keep other participation
   states out of contact timelines.

## Data and verification

The version 1 transfer is one UTF-8 JSON object with a final newline. The
source UUIDs remain in each record. Timestamps use UTC. JSON arrays follow
source ID order. Keep the file private and unmodified. It contains personal
data, form answers, event details and access rules. PostgreSQL builds one
JSON document, so rehearse with the actual dataset size and available
memory. Any export or import error must be resolved before proceeding.

The receipt contains `activated: true`, `version: 1`, `sha256` as lowercase hex over the **exact
file bytes**, and `counts` for `events`, `sessions`, `fields`, `registrations`,
`schedules`, `invitations`, `mailings`, `recipients`, `grants`, `permissions`, `outbound`, `activities`, `customFields`, `groups` and `views`.
Every array needs a count, even when empty. A digest checks consistency. Deliver the receipt from the
trusted Event operator through a protected channel.

The file also records the `publicEventsPage` setting. Registration email, name, contact ID, deletion
and delivery status support review. Private link hashes, recipient merge
data and outbound bodies are excluded. Link flags record which people may
need new links. A complete database backup remains necessary for rollback.

The upgrade retires the event tables, related timeline entries, event-only
mailings, direct event messages, queued jobs, webhook deliveries, settings,
grants and scopes. Ordinary contacts, forms, submissions, segments, mailings,
sent correspondence and audit history remain subject to normal CRM access
and retention. Existing attribution can still identify a historical public
registration. Remove temporary copies once reconciliation finishes. Limit
recovery copies to authorized operators under the backup retention policy.

## Roll back

Before the database upgrade, discard the isolated import and restart only
the original CRM if needed. After it, stop Event traffic and workers first.
Capture new changes and delivery results in both systems. Restore the old
CRM backup, matching keys and old image into an isolated environment.
Reconcile all new writes and already sent or uncertain deliveries before
reenabling any queue. Test it there, switch public paths back, then start
only the restored owner. Never run the old image on the upgraded schema.
