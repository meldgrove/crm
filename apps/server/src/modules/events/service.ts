import { config } from "../../config";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ContactEvents, Details, Listing, PublicPage, Session } from "@crm/shared/api/events";
import { roleAtLeast } from "@crm/shared/roles";
import { visibleWhere, requireAccess } from "../../access/records";
import { requireUser, type ServiceContext } from "../../core/context";
import { getPool } from "../../db/client";
import { notFound } from "../../http/errors";
import { isAdmin, one, permitted, type Staff } from "./events";
import type { Person } from "./participants";
import { deliveries, missingLink } from "./queue";

export async function listEvents(staff: Staff): Promise<Listing> {
  const { rows } = await getPool().query<Listing["events"][number]>(
    "SELECT id,title,status,visibility FROM crm_events WHERE owner=$1 OR $2 ORDER BY created DESC,id",
    [staff.id, isAdmin(staff)],
  );
  return {
    events: rows,
    staff: {
      id: staff.id,
      name: staff.name,
      role: staff.role === "admin" || staff.role === "superadmin" ? staff.role : "organizer",
    },
    canInviteSegments: roleAtLeast(staff.role, "manager"),
  };
}

type SessionRow = Omit<Session, "starts" | "ends"> & { starts: Date; ends: Date };
function serialize<T extends Omit<SessionRow, "capacity">>(row: T) {
  return { ...row, starts: row.starts.toISOString(), ends: row.ends.toISOString() };
}

export async function details(staff: Staff, id: string): Promise<Details> {
  const db = getPool();
  const event = await one<Details["event"]>(
    db,
    `SELECT id,title,description,visibility,status,question,fields,revision,reminder_hours,rsvp_hours
     FROM crm_events WHERE id=$1 AND (owner=$2 OR $3)`,
    [id, staff.id, isAdmin(staff)],
  );
  const sessions = await db.query<SessionRow>(
    `SELECT id,title,starts,ends,capacity,location,meeting_url AS "meetingUrl"
     FROM event_occurrences WHERE event_id=$1 ORDER BY starts,id`,
    [id],
  );
  const messages = await deliveries(db, id);
  // Roster access includes the guest's own answers, never a private contact's
  // profile, contact ID, relationship history or management token.
  const people = await db.query<Omit<Details["people"][number], "deliveries">>(
    `SELECT p.id,p.occurrence_id,p.name,p.email,p.answer,p.answers,p.state,(${missingLink}) as "needsLink"
     FROM event_participants p JOIN event_occurrences o ON p.occurrence_id=o.id
     WHERE o.event_id=$1 ORDER BY p.joined,p.id`,
    [id],
  );
  return {
    event,
    publicUrl: config().publicUrl + "/e/" + id,
    sessions: sessions.rows.map(serialize),
    people: people.rows.map((person) => ({ ...person, deliveries: messages.get(person.id) ?? [] })),
  };
}

export async function contactEvents(ctx: ServiceContext, contactId: string): Promise<ContactEvents> {
  const staff = requireUser(ctx);
  await requireAccess(ctx, "contact", contactId, "read");
  const { rows } = await ctx.db.execute<ContactEvents["items"][number]>(sql`
    SELECT e.id AS "eventId",e.title,o.title AS session,o.starts,p.state
    FROM event_participants p JOIN event_occurrences o ON p.occurrence_id=o.id
      JOIN crm_events e ON o.event_id=e.id JOIN contacts ON p.contact_id=contacts.id
    WHERE contacts.id=${contactId} AND ${visibleWhere(ctx, "contact")} AND (e.owner=${staff.id} OR ${isAdmin(staff)})
    ORDER BY o.starts DESC, o.id`);
  return { items: rows.map((row) => ({ ...row, starts: new Date(row.starts).toISOString() })) };
}

export async function guestPage(id: string, token: string | undefined, keys: string[]): Promise<PublicPage> {
  const db = getPool();
  const event = await one<PublicPage["event"]>(
    db,
    "SELECT id,title,description,question,fields,visibility,status,revision FROM crm_events WHERE id=$1 AND status IN ('published','cancelled')",
    [id],
  );
  let person: Person | undefined;
  if (token) {
    const ref = z.uuid().safeParse(token.split(".")[0]);
    if (!ref.success) throw notFound();
    person = await one<Person>(
      db,
      "SELECT p.* FROM event_participants p JOIN event_occurrences o ON o.id=p.occurrence_id WHERE p.id=$1 AND o.event_id=$2",
      [ref.data, id],
    );
    if (!permitted(person, token, keys)) throw notFound();
  }
  if (!person && event.visibility !== "public") throw notFound();
  const { rows } = await db.query<Omit<SessionRow, "capacity">>(
    `SELECT o.id,o.title,o.starts,o.ends,o.location,
      CASE WHEN EXISTS (SELECT 1 FROM event_participants p WHERE p.occurrence_id=o.id
        AND p.id=$3 AND p.revision=$4 AND p.state IN ('registered','attended'))
        THEN o.meeting_url ELSE '' END AS "meetingUrl"
      FROM event_occurrences o WHERE o.event_id=$1 AND ($2::uuid IS NULL OR o.id=$2) ORDER BY o.starts,o.id`,
    [id, person?.occurrence_id, event.status === "published" ? person?.id : null, person?.revision],
  );
  return {
    event,
    sessions: rows.map(serialize),
    person: person ? { email: person.email, state: person.state } : undefined,
  };
}
