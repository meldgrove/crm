import { sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import type { Pool, PoolClient } from "pg";
import type { Delivery } from "@crm/shared/api/events";
import { config } from "../../config";
import { eventLinkKeys } from "../../core/crypto";
import { getDb, getPool } from "../../db/client";
import { handOff } from "../../email/handoff";
import { canSend, systemEmailSender } from "../../email/transport";
import { inviteAllowed } from "./contact";
import { transaction } from "./events";
import { message } from "./mail";
import type { Person } from "./participants";

export type QueuedMessage = Person & {
  email: string;
  delivery_id: string;
  kind: "pending" | "invited" | "registered" | "waitlisted" | "cancelled" | "updated" | "reminder" | "rsvp";
  calendar: boolean;
  event_id: string;
  title: string;
  session: string;
  starts: Date;
  ends: Date;
  location: string;
  meeting_url: string;
};

// The wait doubles from 10 minutes, so the last attempt is about a day after the first.
const maxAttempts = 8;
const messages = `event_deliveries d JOIN event_participants p ON d.participant_id=p.id
  JOIN event_occurrences o ON p.occurrence_id=o.id JOIN crm_events e ON o.event_id=e.id`;
// Each change supersedes unsent messages. A pending calendar removal is
// still required after a re-invitation until another booking replaces it.
const owed = `d.sent IS NULL AND p.email IS NOT NULL
  AND (d.revision=p.revision OR (d.kind='cancelled' AND d.calendar
    AND p.state IN ('pending','invited','waitlisted')
    AND NOT EXISTS (SELECT 1 FROM event_deliveries newer WHERE newer.participant_id=p.id
      AND newer.calendar AND newer.revision>d.revision)))
  AND (d.kind='cancelled' OR (e.status='published' AND o.starts>now()))`;
const automation =
  "coalesce((select (value->>'automation')::boolean from settings where key='modules'),true)";

async function reminders(tx: PoolClient, guests: string[]) {
  if (!guests.length) return;
  await tx.query(
    `WITH times AS (
      select p.id,p.revision,case p.state when 'invited' then 'rsvp' else 'reminder' end kind,
        o.starts-make_interval(hours=>h.hours) due
      from event_participants p join event_occurrences o on o.id=p.occurrence_id
        join crm_events e on e.id=o.event_id
        cross join lateral (select case p.state when 'invited' then e.rsvp_hours else e.reminder_hours end hours) h
      where p.id=any($1::uuid[]) and p.state in ('invited','registered') and p.email is not null
        and e.status='published' and h.hours>0 and ${automation})
    insert into event_deliveries(participant_id,revision,kind,due)
      select id,revision,kind,due from times where due>now()
      on conflict (participant_id,revision,kind) do nothing`,
    [guests],
  );
}

export async function rescheduleReminders(tx: PoolClient, eventId: string) {
  const { rows } = await tx.query<{ id: string }>(
    `select p.id from event_participants p join event_occurrences o on o.id=p.occurrence_id where o.event_id=$1`,
    [eventId],
  );
  const ids = rows.map((r) => r.id);
  // A reminder already handed to SMTP must never be rescheduled.
  await tx.query(
    `delete from event_deliveries where participant_id=any($1::uuid[]) and kind in ('reminder','rsvp')
     and sent is null and sending is null and not skipped and attempts<${maxAttempts}`,
    [ids],
  );
  await reminders(tx, ids);
}

const linkMessage = "d.participant_id=p.id and d.kind not in ('reminder','rsvp')";
// The guest's current message was given up; one that may have arrived does not count.
const failedLink = `${linkMessage} and d.revision=p.revision and d.sent is null and d.sending is null
  and not d.skipped and d.attempts>=${maxAttempts}`;
// Imported registrations have no private link in the new CRM. A member of
// staff must check the address before a first message can be queued.
export const missingLink = `p.email is not null and p.state in ('invited','pending','registered','waitlisted')
  and (not exists(select 1 from event_deliveries d where ${linkMessage})
    or exists(select 1 from event_deliveries d where ${failedLink}))`;

/** Sends a guest without a private link (`missingLink`) their message: the one given up, or a first one. */
export async function sendLink(tx: PoolClient, guest: string) {
  const { rowCount } = await tx.query(
    `update event_deliveries d set attempts=0,due=now() from event_participants p where p.id=$1 and ${failedLink}`,
    [guest],
  );
  if (!rowCount) await enqueue(tx, [guest], { reminder: false });
}

export async function enqueue(
  tx: PoolClient,
  guests: string[],
  { updated = false, reminder = true, hadPlace = [] as string[] } = {},
) {
  if (!guests.length) return;
  await tx.query(
    `insert into event_deliveries(participant_id,revision,kind,due,calendar)
    select p.id,p.revision,case when $2 then 'updated' else p.state end,now(),
      p.state='cancelled' and (p.id=any($3::uuid[]) or coalesce((
        select sent is null from event_deliveries where participant_id=p.id and calendar
        order by revision desc limit 1),false))
    from event_participants p where p.id=any($1::uuid[]) and p.email is not null`,
    [guests, updated, hadPlace],
  );
  if (reminder) await reminders(tx, guests);
}

export async function carry(tx: PoolClient, guest: string, from: number, to: number) {
  await tx.query(
    "update event_deliveries set revision=$3 where participant_id=$1 and revision=$2 and sent is null",
    [guest, from, to],
  );
}

// Claim and commit before handing anything to SMTP. If delivery is uncertain,
// leave the claim in place so neither a job retry nor a restart can send twice.
export async function deliverNext() {
  const db = getDb(),
    pool = getPool();
  const sender = await systemEmailSender(db);
  if (!canSend(sender)) return false;
  let skipped = false;
  const result = await handOff(db, sender, () =>
    transaction(pool, async (tx) => {
      const {
        rows: [row],
      } = await tx.query<QueuedMessage>(
        `select d.id delivery_id,d.kind,d.calendar,p.id,p.occurrence_id,p.email,p.name,p.state,d.revision,p.link_secret,
        e.id event_id,e.title,o.title as session,o.starts,o.ends,o.location,o.meeting_url
       from ${messages}
       where ${owed} and d.due<=now() and d.attempts<${maxAttempts} and d.sending is null and not d.skipped
       order by d.due,d.id limit 1 for update of d,p skip locked`,
      );
      if (!row) return null;
      if (
        (row.state === "invited" && row.kind !== "cancelled" && !(await inviteAllowed(tx, row.email))) ||
        ((row.kind === "rsvp" || row.kind === "reminder") &&
          !(await tx.query<{ enabled: boolean }>("select " + automation + " as enabled")).rows[0]!.enabled)
      ) {
        await tx.query("update event_deliveries set skipped=true where id=$1", [row.delivery_id]);
        skipped = true;
        return null;
      }
      await tx.query("update event_deliveries set sending=now(),attempts=attempts+1 where id=$1", [
        row.delivery_id,
      ]);
      return {
        record: row.delivery_id,
        message: message(row, config().publicUrl, eventLinkKeys(), sender.fromEmail),
      };
    }),
  );
  if (result.outcome === "nothing" || result.outcome === "wait") return skipped;
  await pool.query(
    `update event_deliveries set
      sent=case when $2='sent' then now() end,
      sending=case when $2='unknown' then '-infinity'::timestamptz end,
      attempts=case when $2='refused' then ${maxAttempts} else attempts end,
      due=case when $2='failed' then now()+interval '10 minutes'*power(2,attempts-1) else due end
      where id=$1`,
    [result.record, result.outcome],
  );
  return true;
}

export async function deliveries(db: Pool | PoolClient, event: string) {
  const { rows } = await db.query<{ id: string; list: Delivery[] }>(
    `SELECT p.id,json_agg(json_build_object('kind',d.kind,'due',d.due,'sent',d.sent,'attempts',d.attempts,
      'status',CASE WHEN d.sent IS NOT NULL THEN 'sent'
        WHEN d.sending<now()-interval '30 minutes' THEN 'unknown'
        WHEN d.sending IS NOT NULL THEN 'sending' WHEN d.skipped THEN 'skipped'
        WHEN d.attempts>=${maxAttempts} THEN 'failed'
        WHEN d.attempts>0 THEN 'retrying' WHEN d.due>now() THEN 'scheduled' ELSE 'queued' END
      ) ORDER BY d.due,d.id) AS list
    FROM ${messages}
    WHERE e.id=$1 AND ((d.sent IS NOT NULL AND d.revision=p.revision) OR (${owed})) GROUP BY p.id`,
    [event],
  );
  return new Map(rows.map((row) => [row.id, row.list]));
}

export async function hasPendingEventMail(tx: Tx) {
  const result =
    await tx.execute(sql`select 1 from ${sql.raw(messages)} where ${sql.raw(owed)} and not d.skipped and
   ((d.sending is null and d.attempts<${maxAttempts}) or d.sending>=now()-interval '30 minutes') limit 1`);
  return result.rows.length > 0;
}
