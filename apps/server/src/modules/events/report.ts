import { and, eq, ne, sql } from "drizzle-orm";
import type { EventReport } from "@crm/shared/api/events";
import { contacts, eventRegistrations } from "../../db/schema";
import type { ServiceContext } from "../../core/context";
import { isValidTimeZone } from "../../records/sql";
import { countRegistrations, placesTaken } from "./model";
import { readableContact } from "../../access/contacts";
import { eventForRead } from "./service";

/**
 * `GET /events/{id}/report`: registration counts, RSVPs, attendance and
 * registrations per day, over the contacts you can read. Places taken counts
 * every registration (it is what the capacity check uses).
 */
export async function eventReport(ctx: ServiceContext, eventId: string): Promise<EventReport> {
  const event = await eventForRead(ctx, eventId);
  const readable = and(eq(eventRegistrations.eventId, eventId), readableContact(ctx.principal));
  const zone = isValidTimeZone(event.timeZone) ? event.timeZone : "UTC";
  const day = sql<string>`to_char((coalesce(${eventRegistrations.confirmedAt}, ${eventRegistrations.registeredAt}) at time zone ${zone})::date, 'YYYY-MM-DD')`;
  const [counts, taken, rsvpRows, perDay] = await Promise.all([
    countRegistrations(ctx.db, readable),
    placesTaken(ctx.db, eventId),
    ctx.db
      .select({ rsvp: eventRegistrations.rsvp, count: sql<number>`count(*)::int` })
      .from(eventRegistrations)
      .innerJoin(contacts, eq(contacts.id, eventRegistrations.contactId))
      .where(and(readable, sql`${eventRegistrations.invitedAt} is not null`))
      .groupBy(eventRegistrations.rsvp),
    ctx.db
      .select({ date: day, count: sql<number>`count(*)::int` })
      .from(eventRegistrations)
      .innerJoin(contacts, eq(contacts.id, eventRegistrations.contactId))
      .where(and(readable, ne(eventRegistrations.status, "pending")))
      // By position: the day expression carries a parameter, which PostgreSQL can't match twice.
      .groupBy(sql`1`)
      .orderBy(sql`1`),
  ]);
  const rsvp = { accepted: 0, declined: 0, maybe: 0, none: 0 };
  for (const row of rsvpRows) rsvp[row.rsvp ?? "none"] += Number(row.count);
  const expected = counts.registered + counts.attended + counts.no_show;
  return {
    counts,
    rsvp,
    capacity: event.capacity,
    placesTaken: taken,
    attendanceRate: expected > 0 ? counts.attended / expected : null,
    registrationsPerDay: perDay.map((row) => ({ date: row.date, count: Number(row.count) })),
  };
}
