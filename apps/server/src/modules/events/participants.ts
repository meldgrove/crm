import type { PoolClient } from "pg";
import { carry, enqueue } from "./queue";
import { seatStates, type Answers } from "@crm/shared/api/events";
import { linkGuest } from "./contact";

export type Person = {
  id: string;
  occurrence_id: string;
  email: string | null;
  name: string;
  state: string;
  revision: number;
  link_secret: string;
};

// Participant and attendance changes. Each function makes one
// change with all that follows from it: seat, revision, private link, messages,
// contact linking and promotion. The caller holds the event lock and has
// checked that the change is allowed.

const ids = (people: Pick<Person, "id">[]) => people.map((person) => person.id);

async function freeSeats(tx: PoolClient, session: string) {
  const { rows } = await tx.query<{ free: number }>(
    `SELECT o.capacity-count(p.id)::int AS free FROM event_occurrences o LEFT JOIN event_participants p
      ON p.occurrence_id=o.id AND p.state = ANY($2::text[]) WHERE o.id=$1 GROUP BY o.id`,
    [session, seatStates],
  );
  // A CRM import can bring more guests than the session has seats.
  return Math.max(0, rows[0]!.free);
}
async function nextState(tx: PoolClient, session: string) {
  return (await freeSeats(tx, session)) ? "registered" : "waitlisted";
}

async function promote(tx: PoolClient, session: string) {
  const { rows } = await tx.query<Person>(
    `UPDATE event_participants SET state='registered',revision=revision+1
    WHERE id IN (SELECT id FROM event_participants WHERE occurrence_id=$1 AND state='waitlisted'
      ORDER BY joined,id LIMIT $2) RETURNING *`,
    [session, await freeSeats(tx, session)],
  );
  await enqueue(tx, ids(rows));
}

/** Invite new addresses. `renew` also invites cancelled guests again. Returns how many were invited. */
export async function invite(tx: PoolClient, session: string, emails: string[], renew: boolean) {
  const { rows } = await tx.query<Person>(
    `INSERT INTO event_participants(occurrence_id,email,state) SELECT $1,address,'invited' FROM unnest($2::text[]) AS address
    ON CONFLICT (occurrence_id,email) DO UPDATE SET state='invited',revision=event_participants.revision+1,
      link_secret=gen_random_uuid(),contact_id=NULL,name='',answer='',answers='{}',joined=now()
      WHERE $3 AND event_participants.state='cancelled' RETURNING *`,
    [session, emails, renew],
  );
  for (const person of rows) await linkGuest(tx, person.id);
  await enqueue(tx, ids(rows));
  return rows.length;
}

/** Take a registration. Only a guest who has `proven` access to the mailbox gets a place right away. */
export async function register(
  tx: PoolClient,
  session: string,
  guest: { email: string; name: string; answer: string; answers: Answers },
  proven: boolean,
) {
  const state = proven ? await nextState(tx, session) : "pending";
  const { rows } = await tx.query<Person>(
    `INSERT INTO event_participants(occurrence_id,email,name,answer,state,answers) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT (occurrence_id,email) DO UPDATE SET name=$3,answer=$4,state=$5,answers=$6,contact_id=CASE WHEN $5='pending' THEN NULL ELSE event_participants.contact_id END,revision=event_participants.revision+1,joined=clock_timestamp(),link_secret=gen_random_uuid()
    RETURNING *`,
    [session, guest.email, guest.name, guest.answer, state, guest.answers],
  );
  if (proven) await linkGuest(tx, rows[0]!.id);
  await enqueue(tx, ids(rows));
  return rows[0]!;
}

/** Give a pending guest a place or a spot on the waiting list. Returns the new state. */
export async function confirm(tx: PoolClient, person: Person) {
  const state = await nextState(tx, person.occurrence_id);
  await tx.query(
    "UPDATE event_participants SET state=$2,revision=revision+1,joined=clock_timestamp() WHERE id=$1",
    [person.id, state],
  );
  await linkGuest(tx, person.id);
  await enqueue(tx, [person.id]);
  return state;
}

export async function checkIn(tx: PoolClient, person: Person) {
  await tx.query("UPDATE event_participants SET state='attended',revision=revision+1 WHERE id=$1", [
    person.id,
  ]);
}

export async function undoCheckIn(tx: PoolClient, person: Person) {
  await tx.query("UPDATE event_participants SET state='registered',revision=revision+1 WHERE id=$1", [
    person.id,
  ]);
  // The same registration is back, so its unsent messages count again.
  await carry(tx, person.id, person.revision - 1, person.revision + 1);
}

async function withdraw(tx: PoolClient, guests: string[], newLink: boolean) {
  const { rows } = await tx.query<Person & { previous: string }>(
    `WITH previous AS (SELECT id,state FROM event_participants WHERE id=ANY($1::uuid[]) AND state<>'cancelled')
     UPDATE event_participants p SET state='cancelled',revision=revision+1,
      link_secret=CASE WHEN $2 THEN gen_random_uuid() ELSE link_secret END
    FROM previous WHERE previous.id=p.id RETURNING p.*,previous.state AS previous`,
    [guests, newLink],
  );
  const attended = rows.filter((row) => row.previous === "attended");
  const registered = rows.filter((row) => row.previous === "registered");
  await enqueue(tx, ids(rows), { hadPlace: ids([...attended, ...registered]) });
}

/** Cancel one guest. Their private link stops working and a free seat goes to the waiting list. */
export async function cancel(tx: PoolClient, person: Person) {
  await withdraw(tx, [person.id], true);
  await promote(tx, person.occurrence_id);
}

/**
 * Cancel an event for everyone it still concerns. Sessions that are over and
 * attendance at a session that has started stay as they are. Private links
 * keep opening the page that says so.
 */
export async function cancelAll(tx: PoolClient, event: string) {
  const { rows } = await tx.query<Pick<Person, "id">>(
    `SELECT p.id FROM event_participants p JOIN event_occurrences o ON o.id=p.occurrence_id
    WHERE o.event_id=$1 AND o.ends>now() AND NOT (p.state='attended' AND o.starts<=now())`,
    [event],
  );
  await withdraw(tx, ids(rows), false);
}

/**
 * Follow up on a saved change to a session. Keep each guest's private link,
 * state and queue position. One update includes the current registration
 * instructions even if the original mail is still queued.
 */
export async function sessionChanged(
  tx: PoolClient,
  session: string,
  notify: "everyone" | "confirmed" | "nobody",
  moreSeats: boolean,
) {
  if (notify !== "nobody") {
    const { rows } = await tx.query<Person>(
      `UPDATE event_participants SET revision=revision+1 WHERE occurrence_id=$1 AND email IS NOT NULL
        AND (state='registered' OR ($2 AND state IN ('invited','pending','waitlisted'))) RETURNING *`,
      [session, notify === "everyone"],
    );
    await enqueue(tx, ids(rows), { updated: true });
  }
  // Promote last. The confirmation then replaces the update for the same guest.
  if (moreSeats) await promote(tx, session);
}
