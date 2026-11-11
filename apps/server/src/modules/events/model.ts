import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type {
  Registration,
  RegistrationCounts,
  RegistrationState,
  RegistrationStatus,
} from "@crm/shared/api/events";
import type { Actor } from "@crm/shared/attribution";
import { contactName } from "@crm/shared/format";
import { isLocale } from "@crm/shared/locales";
import type { DbOrTx } from "../../db/client";
import { contacts, eventRegistrations, events } from "../../db/schema";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { notFound } from "../../http/errors";

/**
 * Rows, loaders and representations shared by the event services, the
 * public pages and the jobs.
 */

export type EventRow = typeof events.$inferSelect;
export type RegistrationRow = typeof eventRegistrations.$inferSelect;

/** The actor of public registrations, confirmations and registrant changes. */
export const PUBLIC_ACTOR: Actor = { kind: "public_registration", id: null, label: "Public registration" };

export async function loadEventRow(
  db: DbOrTx,
  id: string,
  options: { includeDeleted?: boolean; lock?: boolean } = {},
): Promise<EventRow> {
  const query = db
    .select()
    .from(events)
    .where(and(eq(events.id, id), options.includeDeleted ? undefined : isNull(events.deletedAt)));
  // `no key update` lets registrations of the event be inserted meanwhile (they only need a key share).
  const [row] = options.lock ? await query.for("no key update") : await query;
  if (!row) throw notFound();
  return row;
}

/** Locks the event row: every change of places goes through here first, then the registration rows. */
export function lockEvent(db: DbOrTx, id: string): Promise<EventRow> {
  return loadEventRow(db, id, { lock: true });
}

export function isPast(event: Pick<EventRow, "startAt" | "endAt">, now = new Date()): boolean {
  return (event.endAt ?? event.startAt).getTime() < now.getTime();
}

/** Places held by registrations (registered, attended, no-show), over every registration. */
export async function placesTaken(db: DbOrTx, eventId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(eventRegistrations)
    .where(
      and(
        eq(eventRegistrations.eventId, eventId),
        sql`${eventRegistrations.status} in ('registered', 'attended', 'no_show')`,
      ),
    );
  return Number(row?.count ?? 0);
}

/** Free places; Infinity without a capacity. */
export function freePlaces(event: Pick<EventRow, "capacity">, taken: number): number {
  return event.capacity === null ? Number.POSITIVE_INFINITY : Math.max(0, event.capacity - taken);
}

/**
 * Whether the public form takes registrations now, or why not. Draft and
 * cancelled first, then the event's end, the switch, the deadline and places.
 */
export function registrationState(
  event: Pick<
    EventRow,
    | "status"
    | "startAt"
    | "endAt"
    | "registrationOpen"
    | "registrationDeadline"
    | "capacity"
    | "waitlistEnabled"
  >,
  taken: number,
  now = new Date(),
): RegistrationState {
  if (event.status === "draft") return "draft";
  if (event.status === "cancelled") return "cancelled";
  if (event.status === "completed" || isPast(event, now)) return "past";
  if (!event.registrationOpen) return "closed";
  if (event.registrationDeadline && event.registrationDeadline.getTime() <= now.getTime())
    return "deadline_passed";
  if (freePlaces(event, taken) <= 0 && !event.waitlistEnabled) return "full";
  return "open";
}

// ── Registrations ───────────────────────────────────────────────────────

/** The waitlist order: who joined first moves up first. */
export const waitlistOrder = sql`coalesce(${eventRegistrations.waitlistedAt}, ${eventRegistrations.registeredAt}), ${eventRegistrations.id}`;

const waitlistPosition = sql<number | null>`(case when ${eventRegistrations.status} = 'waitlisted' then (
  select count(*)::int from event_registrations w
  where w.event_id = ${eventRegistrations.eventId} and w.status = 'waitlisted'
    and (coalesce(w.waitlisted_at, w.registered_at), w.id) <= (coalesce(${eventRegistrations.waitlistedAt}, ${eventRegistrations.registeredAt}), ${eventRegistrations.id})
) end)`;

/** The columns `presentRegistration` reads. */
export const registrationSelection = {
  registration: eventRegistrations,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  email: contacts.email,
  eventTitle: events.title,
  waitlistPosition,
};

export type RegistrationSelection = {
  registration: RegistrationRow;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  eventTitle: string;
  waitlistPosition: number | null;
};

/** Registrations with their contact and event, filtered by `where`. */
export function selectRegistrations(db: DbOrTx, where: SQL | undefined) {
  return db
    .select(registrationSelection)
    .from(eventRegistrations)
    .innerJoin(contacts, eq(contacts.id, eventRegistrations.contactId))
    .innerJoin(events, eq(events.id, eventRegistrations.eventId))
    .where(where);
}

export function contactLabel(row: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}) {
  return contactName(row) || row.email || "Unknown";
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

export function presentRegistration(row: RegistrationSelection): Registration {
  const r = row.registration;
  return {
    id: r.id,
    event: { id: r.eventId, label: row.eventTitle },
    contact: { id: r.contactId, label: contactLabel(row), email: row.email },
    status: r.status,
    rsvp: r.rsvp,
    answers: r.answers as Registration["answers"],
    source: r.source,
    locale: isLocale(r.locale) ? r.locale : "en",
    unverifiedMatch: r.unverifiedMatch,
    invitedAt: iso(r.invitedAt),
    confirmedAt: iso(r.confirmedAt),
    waitlistedAt: iso(r.waitlistedAt),
    waitlistPosition: row.waitlistPosition === null ? null : Number(row.waitlistPosition),
    checkedInAt: iso(r.checkedInAt),
    cancelledAt: iso(r.cancelledAt),
    registeredAt: r.registeredAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** One registration as the system sees it (webhooks), or null when it no longer exists. */
export async function registrationRepresentation(db: DbOrTx, id: string): Promise<Registration | null> {
  const [row] = await selectRegistrations(db, eq(eventRegistrations.id, id));
  return row ? presentRegistration(row) : null;
}

/**
 * The webhook a registration change fires. Unconfirmed registrations
 * (pending) are not registrations yet for subscribers: `registration_created`
 * fires when one is created in another status, or when a pending one is
 * confirmed or accepted; later changes fire `registration_updated`.
 */
export function registrationTopic(
  before: RegistrationStatus | null,
  after: RegistrationStatus | null,
): "event.registration_created" | "event.registration_updated" | null {
  if (after === null) return before === null || before === "pending" ? null : "event.registration_updated";
  if (after === "pending") return null;
  if (before === null || before === "pending") {
    return after === "cancelled" && before === "pending" ? null : "event.registration_created";
  }
  return "event.registration_updated";
}

export async function emitRegistrationChange(
  db: DbOrTx,
  registrationId: string,
  before: RegistrationStatus | null,
  after: RegistrationStatus,
) {
  const topic = registrationTopic(before, after);
  if (!topic) return;
  const data = await registrationRepresentation(db, registrationId);
  if (data) await emitEvent(db, topic, data);
}

/** The timeline entry of a registration change on the contact. */
export async function registrationActivity(
  db: DbOrTx,
  input: {
    registration: Pick<RegistrationRow, "id" | "contactId" | "status" | "unverifiedMatch">;
    event: Pick<EventRow, "id" | "title">;
    title: string;
    actor: Actor;
    metadata?: Record<string, unknown>;
  },
) {
  await addActivity(db, {
    entityType: "contact",
    entityId: input.registration.contactId,
    type: "registration",
    title: `${input.title}: ${input.event.title}`,
    related: { type: "event", id: input.event.id },
    metadata: {
      status: input.registration.status,
      ...(input.registration.unverifiedMatch ? { unverifiedMatch: true } : {}),
      ...input.metadata,
      eventId: input.event.id,
      registrationId: input.registration.id,
    },
    actor: input.actor,
  });
}

/** Registrations per status (plus invitations) under a condition on `event_registrations`. */
export async function countRegistrations(db: DbOrTx, where: SQL | undefined): Promise<RegistrationCounts> {
  const rows = await db
    .select({
      status: eventRegistrations.status,
      count: sql<number>`count(*)::int`,
      invited: sql<number>`count(*) filter (where ${eventRegistrations.invitedAt} is not null)::int`,
    })
    .from(eventRegistrations)
    .innerJoin(contacts, eq(contacts.id, eventRegistrations.contactId))
    .where(where)
    .groupBy(eventRegistrations.status);
  const counts: RegistrationCounts = {
    pending: 0,
    registered: 0,
    waitlisted: 0,
    cancelled: 0,
    attended: 0,
    no_show: 0,
    invited: 0,
  };
  for (const row of rows) {
    counts[row.status] = Number(row.count);
    counts.invited += Number(row.invited);
  }
  return counts;
}
