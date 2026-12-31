import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { missingLink, sendLink } from "./queue";
import * as participants from "./participants";
import type { Person } from "./participants";
import { signup, type Draft, type Field, type SessionInput } from "@crm/shared/api/events";
import { moduleEnabled } from "../../core/modules";
import { auditBy } from "../../core/audit";
import { drizzle } from "drizzle-orm/node-postgres";
import { schema } from "../../db/client";
import { actorOf, type UserPrincipal } from "../../auth/principal";
import { badRequest, conflict, notFound } from "../../http/errors";
import { inviteAllowed } from "./contact";
import { validAnswers } from "./registration";
import type { Pool, PoolClient, QueryResultRow } from "pg";

export type Staff = UserPrincipal;

export function recordChange(tx: PoolClient, staff: Staff | undefined, event: string, action: string) {
  return auditBy(
    drizzle(tx, { schema }),
    staff ? actorOf(staff) : { kind: "public_registration", id: null, label: null },
    { entityType: "event", entityId: event, action },
  );
}

export function isAdmin(staff: Staff | undefined) {
  return staff?.role === "admin" || staff?.role === "superadmin";
}
type Occurrence = {
  id: string;
  event_id: string;
  title: string;
  capacity: number;
  starts: Date;
  ends: Date;
  status: string;
  visibility: string;
  question: string;
  revision: number;
  fields: Field[];
};
export type DB = Pool | PoolClient;

export async function one<T extends QueryResultRow>(db: DB, sql: string, params: unknown[]): Promise<T> {
  const row = (await db.query<T>(sql, params)).rows[0];
  if (!row) throw notFound();
  return row;
}
export async function transaction<T>(db: Pool, run: (tx: PoolClient) => Promise<T>) {
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    // A module switch waits for in-flight writes, including publication and queued mail.
    await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('crm.modules'))");
    if (!(await moduleEnabled("events", drizzle(tx, { schema })))) throw notFound();
    const result = await run(tx);
    await tx.query("COMMIT");
    return result;
  } catch (error) {
    await tx.query("ROLLBACK");
    throw error;
  } finally {
    tx.release();
  }
}
/** `keys`: `eventLinkKeys()`. The first one signs. */
export function linkToken(person: Person, [key]: string[]) {
  return (
    person.id +
    "." +
    createHmac("sha256", key!)
      .update(person.id + ":" + person.link_secret)
      .digest("base64url")
  );
}
export function permitted(person: Person, token: string | undefined, keys: string[]) {
  if (!token) return false;
  const given = Buffer.from(token);
  return keys.some((key) => {
    const wanted = Buffer.from(linkToken(person, [key]));
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  });
}

export async function addSession(tx: PoolClient, id: string, s: SessionInput) {
  await tx.query(
    `INSERT INTO event_occurrences(event_id,title,starts,ends,capacity,location,meeting_url)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, s.title, s.starts, s.ends, s.capacity, s.location, s.meetingUrl],
  );
}

export async function createEvent(db: Pool, staff: Staff, data: Draft) {
  if (data.question && data.fields.length) throw badRequest("Use one registration form.");
  if (data.question)
    data.fields.push({ id: randomUUID(), type: "textarea", label: data.question, required: true });
  return transaction(db, async (tx) => {
    const { id } = await one<{ id: string }>(
      tx,
      "INSERT INTO crm_events(owner,title,description,visibility,question,fields,reminder_hours,rsvp_hours) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [
        staff.id,
        data.title,
        data.description,
        data.visibility,
        data.question,
        JSON.stringify(data.fields),
        data.reminderHours,
        data.rsvpHours,
      ],
    );
    for (const s of data.sessions) await addSession(tx, id, s);
    await recordChange(tx, staff, id, "event.create");
    return { id };
  });
}
export async function lockSession(tx: PoolClient, id: string, staff?: Staff) {
  // Lock the event first. Read the schedule in a new statement so a wait
  // for a concurrent edit cannot leave us with the old time or seat limit.
  await one(
    tx,
    `SELECT id FROM crm_events WHERE id=(SELECT event_id FROM event_occurrences WHERE id=$1)
    AND ($2::uuid IS NULL OR owner=$2 OR $3) FOR UPDATE`,
    [id, staff?.id ?? null, isAdmin(staff)],
  );
  return one<Occurrence>(
    tx,
    `SELECT o.*,e.status,e.visibility,e.question,e.fields,e.revision FROM crm_events e JOIN event_occurrences o ON e.id=o.event_id
    WHERE o.id=$1`,
    [id],
  );
}
export async function invite(db: Pool, staff: Staff, id: string, address: string) {
  return transaction(db, async (tx) => {
    const session = await lockSession(tx, id, staff);
    if (session.status !== "published" || session.starts <= new Date()) throw conflict("Registration closed");
    if (!(await inviteAllowed(tx, address))) throw conflict("This address cannot receive invitations.");
    const queued = await participants.invite(tx, id, [address], true);
    if (queued) await recordChange(tx, staff, session.event_id, "event.invite");
  });
}
function checkSchedule(session: Occurrence, revision?: number) {
  if (revision !== undefined && session.revision !== revision)
    throw conflict("The event changed. Check the latest details before continuing.");
}

export async function register(db: Pool, id: string, input: unknown, keys: string[]) {
  const data = signup.parse(input);
  return transaction(db, async (tx) => {
    const session = await lockSession(tx, id);
    if (session.status !== "published" || session.starts <= new Date()) throw conflict("Registration closed");

    const old = (
      await tx.query<Person>("SELECT * FROM event_participants WHERE occurrence_id=$1 AND email=$2", [
        id,
        data.email,
      ])
    ).rows[0];
    // Never reveal whether this address has an invitation or a registration.
    if (
      session.visibility === "invitation" &&
      (!old || old.state !== "invited" || !permitted(old, data.token, keys))
    )
      return;
    checkSchedule(session, data.revision);
    const legacy = session.question && session.fields[0];
    if (legacy && data.answer && !Object.keys(data.answers).length) data.answers[legacy.id] = data.answer;
    if (!validAnswers(session.fields, data.answers))
      throw badRequest("Check the answers to the registration questions.");
    const invited = old?.state === "invited" && permitted(old, data.token, keys);
    if (data.token && !invited) throw conflict("This invitation is no longer available.");
    // A public form cannot invalidate somebody else's private invitation.
    if (old && !invited && old.state !== "cancelled") return;
    const answer = legacy ? String(data.answers[legacy.id] ?? "") : "";
    const person = await participants.register(tx, id, { ...data, answer }, invited);
    if (invited) await recordChange(tx, undefined, session.event_id, "event.register");
    // Only the owner of the invitation can be told the outcome and given a
    // new management link. Anonymous requests always get the same response.
    if (invited) return { state: person.state, token: linkToken(person, keys) };
  });
}

export async function confirmRegistration(
  db: Pool,
  id: string,
  token: string,
  keys: string[],
  revision?: number,
) {
  return transaction(db, async (tx) => {
    const ref = await one<Person>(tx, "SELECT occurrence_id FROM event_participants WHERE id=$1", [id]);
    const session = await lockSession(tx, ref.occurrence_id);
    const old = await one<Person>(tx, "SELECT * FROM event_participants WHERE id=$1", [id]);
    if (!permitted(old, token, keys)) throw notFound();
    if (session.status !== "published" || session.starts <= new Date()) throw conflict("Registration closed");
    if (old.state === "registered" || old.state === "waitlisted") return old.state;
    checkSchedule(session, revision);
    if (old.state !== "pending") throw conflict("This confirmation is no longer available.");
    await recordChange(tx, undefined, session.event_id, "event.confirm");
    return participants.confirm(tx, old);
  });
}

export async function changeParticipant(
  db: Pool,
  id: string,
  action: "cancel" | "check-in" | "undo" | "reissue",
  auth: Staff | { token: string; keys: string[] },
) {
  return transaction(db, async (tx) => {
    const { occurrence_id } = await one<Person>(
      tx,
      "SELECT occurrence_id FROM event_participants WHERE id=$1",
      [id],
    );
    const session = await lockSession(tx, occurrence_id, "token" in auth ? undefined : auth);
    const before = await one<Person>(tx, "SELECT * FROM event_participants WHERE id=$1", [id]);
    if ("token" in auth && (action !== "cancel" || !permitted(before, auth.token, auth.keys)))
      throw notFound();
    if (session.status !== "published" && !(session.status === "completed" && action === "undo"))
      throw conflict("This event is closed.");
    if (action === "reissue") {
      if ("token" in auth || session.starts <= new Date()) throw conflict("Registration closed");
      const guest = await one<{ email: string; state: string }>(
        tx,
        `select email,state from event_participants p where id=$1 and ${missingLink} for update`,
        [id],
      );
      if (guest.state === "invited" && !(await inviteAllowed(tx, guest.email)))
        throw conflict("This address cannot receive invitations.");
      await sendLink(tx, id);
      await recordChange(tx, auth, session.event_id, "event.reissue");
      return;
    }
    const next = action === "cancel" ? "cancelled" : action === "check-in" ? "attended" : "registered";
    if (before.state === next) return;
    if (
      (action === "cancel" && (before.state === "attended" || session.starts <= new Date())) ||
      (action === "check-in" && before.state !== "registered") ||
      (action === "undo" && before.state !== "attended")
    )
      throw conflict("This change is unavailable.");
    if (action === "cancel") await participants.cancel(tx, before);
    else if (action === "check-in") await participants.checkIn(tx, before);
    else await participants.undoCheckIn(tx, before);
    await recordChange(tx, "token" in auth ? undefined : auth, session.event_id, "event." + action);
  });
}

export async function transition(
  db: Pool,
  staff: Staff,
  id: string,
  status: "published" | "cancelled" | "completed",
  revision: number,
) {
  await transaction(db, async (tx) => {
    const old = await one<{ status: string; revision: number }>(
      tx,
      "SELECT status,revision FROM crm_events WHERE id=$1 AND (owner=$2 OR $3) FOR UPDATE",
      [id, staff.id, isAdmin(staff)],
    );
    if (old.status === status) return;
    if (old.revision !== revision) throw conflict("The event changed. Reload before continuing.");
    if (old.status !== (status === "published" ? "draft" : "published"))
      throw conflict("Invalid event status.");
    await tx.query("UPDATE crm_events SET status=$2,revision=revision+1 WHERE id=$1", [id, status]);
    if (status === "cancelled") await participants.cancelAll(tx, id);
    await recordChange(tx, staff, id, "event." + status);
  });
}
