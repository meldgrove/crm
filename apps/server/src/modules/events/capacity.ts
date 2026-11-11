import { and, eq, notInArray } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import type { DbOrTx } from "../../db/client";
import { eventRegistrations } from "../../db/schema";
import { sendRegistrantMail } from "./mail";
import {
  emitRegistrationChange,
  freePlaces,
  isPast,
  placesTaken,
  registrationActivity,
  waitlistOrder,
  type EventRow,
} from "./model";

/**
 * Places and the waitlist. Places are held by registered, checked-in and
 * no-show registrations. Callers lock the event row first (`lockEvent`), so
 * two requests never hand out the same last place.
 */

/** Where a registration that wants a place goes now: a place, the waitlist, or nowhere (full). */
export async function decidePlace(
  db: DbOrTx,
  event: EventRow,
): Promise<"registered" | "waitlisted" | "full"> {
  if (freePlaces(event, await placesTaken(db, event.id)) > 0) return "registered";
  return event.waitlistEnabled ? "waitlisted" : "full";
}

/**
 * Moves the oldest waitlisted registrations up while places are free, emails
 * them their place (with the calendar file) and records the change. Nothing
 * moves for cancelled, completed or past events. Returns the promoted ids.
 */
export async function promoteWaitlisted(
  db: DbOrTx,
  event: EventRow,
  actor: Actor,
  options: { exclude?: string[] } = {},
): Promise<string[]> {
  if (event.status === "cancelled" || event.status === "completed" || isPast(event)) return [];
  const free = freePlaces(event, await placesTaken(db, event.id));
  if (free <= 0) return [];
  const exclude = options.exclude ?? [];
  const candidates = await db
    .select()
    .from(eventRegistrations)
    .where(
      and(
        eq(eventRegistrations.eventId, event.id),
        eq(eventRegistrations.status, "waitlisted"),
        exclude.length > 0 ? notInArray(eventRegistrations.id, exclude) : undefined,
      ),
    )
    .orderBy(waitlistOrder)
    .limit(Number.isFinite(free) ? free : 1000)
    .for("update");
  const promoted: string[] = [];
  for (const candidate of candidates) {
    const [row] = await db
      .update(eventRegistrations)
      .set({ status: "registered", waitlistedAt: null, updatedAt: new Date() })
      .where(and(eq(eventRegistrations.id, candidate.id), eq(eventRegistrations.status, "waitlisted")))
      .returning();
    if (!row) continue;
    promoted.push(row.id);
    await registrationActivity(db, {
      registration: row,
      event,
      title: "Moved up from the waitlist",
      actor,
    });
    await emitRegistrationChange(db, row.id, "waitlisted", "registered");
    await sendRegistrantMail(db, "promoted", event, row);
  }
  return promoted;
}
