import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import Papa from "papaparse";
import { guardFormula } from "@crm/shared/api/imports";
import {
  holdsPlace,
  mayCheckIn,
  type ContactRegistration,
  type Registration,
  type RegistrationCreate,
  type RegistrationExport,
  type RegistrationList,
  type RegistrationListQuery,
  type RegistrationPatch,
  type RegistrationStatus,
} from "@crm/shared/api/events";
import { EXPORT_ROW_LIMIT } from "@crm/shared/api/records";
import { roleAtLeast } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import { contacts, eventRegistrations, events } from "../../db/schema";
import { actorOf } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { emitEvent } from "../../core/events";
import { searchCondition } from "../../core/search-text";
import { requireAccess, visibleWhere } from "../../access/records";
import { readableContact, seesContacts } from "../../access/contacts";
import { AppError, conflict, forbidden, notFound, validationError } from "../../http/errors";
import { decidePlace, promoteWaitlisted } from "./capacity";
import { manageToken, tokenHash } from "./links";
import { sendRegistrantMail } from "./mail";
import {
  countRegistrations,
  emitRegistrationChange,
  lockEvent,
  placesTaken,
  presentRegistration,
  registrationActivity,
  registrationRepresentation,
  selectRegistrations,
  type RegistrationRow,
} from "./model";
import { answerText, mergeAnswers, type Answers } from "./questions";
import { READ_SCOPE, loadQuestions, requireWriter } from "./service";
import { STATUS_LABELS } from "./format";

/**
 * Registrations as staff and integrations see and change them. A
 * registration is visible when its event and its contact are readable;
 * changing it needs write access to the event.
 */

type RegistrationValues = Partial<typeof eventRegistrations.$inferInsert>;

// ── Reading ──────────────────────────────────────────────────────────────

function listWhere(
  ctx: ServiceContext,
  eventId: string,
  filters: { q?: string; status?: RegistrationStatus; invited?: "true" | "false" },
): SQL {
  return and(
    eq(eventRegistrations.eventId, eventId),
    readableContact(ctx.principal),
    filters.q ? searchCondition(contacts.searchText, filters.q) : undefined,
    filters.status ? eq(eventRegistrations.status, filters.status) : undefined,
    filters.invited === "true"
      ? isNotNull(eventRegistrations.invitedAt)
      : filters.invited === "false"
        ? isNull(eventRegistrations.invitedAt)
        : undefined,
  )!;
}

/** Registrations matching a `listWhere` condition. */
async function countMatching(db: DbOrTx, where: SQL): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(eventRegistrations)
    .innerJoin(contacts, eq(contacts.id, eventRegistrations.contactId))
    .where(where);
  return Number(row?.count ?? 0);
}

const SORTS = {
  registeredAt: [eventRegistrations.registeredAt],
  name: [
    sql`lower(coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}))`,
  ],
  status: [
    sql`array_position(array['pending','registered','waitlisted','attended','no_show','cancelled']::text[], ${eventRegistrations.status})`,
  ],
} as const;

/** `GET /events/{id}/registrations`: searched, filtered and paged on the server. */
export async function listRegistrations(
  ctx: ServiceContext,
  eventId: string,
  query: Partial<RegistrationListQuery>,
): Promise<RegistrationList> {
  requireScope(ctx, READ_SCOPE);
  await requireAccess(ctx, "event", eventId, "read");
  const [event] = await ctx.db
    .select({ capacity: events.capacity })
    .from(events)
    .where(eq(events.id, eventId));
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 50;
  const where = listWhere(ctx, eventId, query);
  const order = query.direction === "asc" ? asc : desc;
  const sortBy = SORTS[query.sort ?? "registeredAt"].map((expression) => order(expression));
  const [rows, total, counts, taken] = await Promise.all([
    selectRegistrations(ctx.db, where)
      .orderBy(...sortBy, asc(eventRegistrations.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    countMatching(ctx.db, where),
    countRegistrations(ctx.db, listWhere(ctx, eventId, {})),
    placesTaken(ctx.db, eventId),
  ]);
  return {
    items: rows.map(presentRegistration),
    total,
    page,
    pageSize,
    counts,
    capacity: event?.capacity ?? null,
    placesTaken: taken,
  };
}

/** `GET /registrations?contactId=`: a contact's registrations for events you can read. */
export async function contactRegistrations(
  ctx: ServiceContext,
  contactId: string,
): Promise<{ items: ContactRegistration[] }> {
  requireScope(ctx, READ_SCOPE);
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "contact", contactId, "read");
  const rows = await ctx.db
    .select({
      registration: eventRegistrations,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      eventTitle: events.title,
      eventStartAt: events.startAt,
      eventTimeZone: events.timeZone,
      eventStatus: events.status,
    })
    .from(eventRegistrations)
    .innerJoin(contacts, eq(contacts.id, eventRegistrations.contactId))
    .innerJoin(events, eq(events.id, eventRegistrations.eventId))
    .where(and(eq(eventRegistrations.contactId, contactId), visibleWhere(ctx, "event", "read")))
    .orderBy(desc(events.startAt))
    .limit(200);
  return {
    items: rows.map((row) => ({
      ...presentRegistration({ ...row, waitlistPosition: null }),
      eventStartAt: row.eventStartAt.toISOString(),
      eventTimeZone: row.eventTimeZone,
      eventStatus: row.eventStatus,
    })),
  };
}

/** A registration the principal may see: its event at `level`, its contact readable (`seesContacts`). 404 otherwise. */
async function locateRegistration(ctx: ServiceContext, db: DbOrTx, id: string, level: "read" | "write") {
  const [row] = await db
    .select({ eventId: eventRegistrations.eventId, contactId: eventRegistrations.contactId })
    .from(eventRegistrations)
    .where(eq(eventRegistrations.id, id));
  if (!row || !seesContacts(ctx.principal)) throw notFound();
  try {
    await requireAccess(ctx, "event", row.eventId, "read", db);
    await requireAccess(ctx, "contact", row.contactId, "read", db);
  } catch (error) {
    if (error instanceof AppError) throw notFound();
    throw error;
  }
  if (level === "write") await requireAccess(ctx, "event", row.eventId, "write", db);
  return row;
}

export async function getRegistration(ctx: ServiceContext, id: string): Promise<Registration> {
  requireScope(ctx, READ_SCOPE);
  await locateRegistration(ctx, ctx.db, id, "read");
  const registration = await registrationRepresentation(ctx.db, id);
  if (!registration) throw notFound();
  return registration;
}

async function lockRegistration(db: DbOrTx, id: string): Promise<RegistrationRow> {
  const [row] = await db.select().from(eventRegistrations).where(eq(eventRegistrations.id, id)).for("update");
  if (!row) throw notFound();
  return row;
}

// ── Status changes ───────────────────────────────────────────────────────

/** Columns that go with entering `next` from `current`. */
export function statusColumns(
  current: Pick<RegistrationRow, "status" | "checkedInAt" | "confirmedAt" | "invitedAt" | "rsvp">,
  next: RegistrationStatus,
  now: Date,
): RegistrationValues {
  const values: RegistrationValues = { status: next };
  values.checkedInAt = next === "attended" ? (current.checkedInAt ?? now) : null;
  values.cancelledAt = next === "cancelled" ? now : null;
  values.waitlistedAt = next === "waitlisted" ? (current.status === "waitlisted" ? undefined : now) : null;
  if (values.waitlistedAt === undefined) delete values.waitlistedAt;
  if (current.status === "pending" && next !== "pending") {
    // Confirmed by staff (or the registrant): the emailed link has done its job.
    values.confirmationTokenHash = null;
    values.confirmationExpiresAt = null;
    if (next !== "cancelled") values.confirmedAt = current.confirmedAt ?? now;
    if (current.invitedAt && (current.rsvp === null || current.rsvp === "maybe")) {
      values.rsvp = next === "cancelled" ? "declined" : "accepted";
    }
  }
  return values;
}

function activityTitle(before: RegistrationRow, after: RegistrationStatus): string {
  const invitation = before.invitedAt !== null;
  if (after === "cancelled")
    return before.status === "pending" && invitation ? "Invitation declined" : "Registration cancelled";
  if (after === "attended") return "Checked in";
  if (before.status === "attended" && after === "registered") return "Check-in removed";
  if (before.status === "pending") {
    if (after === "waitlisted") return "Waitlisted";
    return invitation ? "Invitation accepted" : "Registration confirmed";
  }
  if (after === "waitlisted") return "Moved to the waitlist";
  if (after === "no_show") return "Marked as not attended";
  return "Registered";
}

const CREATED_TITLES: Record<RegistrationStatus, string> = {
  pending: "Awaiting confirmation",
  registered: "Registered",
  waitlisted: "Waitlisted",
  attended: "Checked in",
  no_show: "Marked as not attended",
  cancelled: "Registration cancelled",
};

type StaffChange = {
  status?: RegistrationStatus;
  rsvp?: RegistrationPatch["rsvp"];
  answers?: Answers;
  /** Only used by check-in: refuse cancelled registrations. */
  checkIn?: boolean;
};

/**
 * Applies a staff change with the capacity rules: entering `registered`
 * needs a free place (409 otherwise); leaving a place moves the waitlist up.
 */
async function applyStaffChange(ctx: ServiceContext, id: string, change: StaffChange): Promise<Registration> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  await ctx.db.transaction(async (tx) => {
    const located = await locateRegistration(ctx, tx, id, "write");
    const event = await lockEvent(tx, located.eventId);
    const current = await lockRegistration(tx, id);
    const now = new Date();
    let next: RegistrationStatus = current.status;

    if (change.checkIn !== undefined) {
      if (change.checkIn) {
        if (!mayCheckIn(current.status)) {
          throw conflict("A cancelled registration can't be checked in. Change its status first.");
        }
        next = "attended";
      } else if (current.status === "attended") {
        next = "registered";
      }
    } else if (change.status !== undefined) {
      if (change.status === "attended" && !mayCheckIn(current.status)) {
        throw conflict("A cancelled registration can't be checked in. Change its status first.");
      }
      next = change.status;
    } else if (change.rsvp !== undefined && current.status === "pending" && current.invitedAt) {
      // Answering an open invitation.
      if (change.rsvp === "accepted") next = "registered";
      if (change.rsvp === "declined") next = "cancelled";
    }

    if (next === "registered" && !holdsPlace(current.status) && change.checkIn === undefined) {
      const decision = await decidePlace(tx, event);
      if (decision !== "registered") {
        if (change.status === undefined && decision === "waitlisted") next = "waitlisted";
        else
          throw conflict("The event is full. Raise the capacity or keep this registration on the waitlist.");
      }
    }

    const values: RegistrationValues = {};
    if (next !== current.status) Object.assign(values, statusColumns(current, next, now));
    if (change.rsvp !== undefined) values.rsvp = change.rsvp;
    if (change.answers !== undefined) {
      const questions = await loadQuestions(tx, event.id);
      values.answers = mergeAnswers(questions, current.answers as Answers, change.answers);
    }
    const changed = Object.entries(values).filter(
      ([key, value]) =>
        JSON.stringify(value ?? null) !== JSON.stringify(current[key as keyof RegistrationRow] ?? null),
    );
    if (changed.length === 0) return;
    const [updated] = await tx
      .update(eventRegistrations)
      .set({ ...values, updatedAt: now })
      .where(eq(eventRegistrations.id, id))
      .returning();
    if (next !== current.status) {
      await registrationActivity(tx, {
        registration: updated!,
        event,
        title: activityTitle(current, next),
        actor: actorNow,
        metadata: { previousStatus: current.status },
      });
    }
    await audit(tx, ctx, {
      action: "update",
      entityType: "event_registration",
      entityId: id,
      changes: {
        eventId: event.id,
        contactId: current.contactId,
        ...Object.fromEntries(
          changed.map(([key, value]) => [key, [current[key as keyof RegistrationRow] ?? null, value]]),
        ),
      },
    });
    await emitRegistrationChange(tx, id, current.status, next);
    if (holdsPlace(current.status) && !holdsPlace(next)) {
      await promoteWaitlisted(tx, event, actorNow, { exclude: [id] });
    }
  });
  return (await registrationRepresentation(ctx.db, id))!;
}

/** `PATCH /registrations/{id}`. */
export function updateRegistration(ctx: ServiceContext, id: string, patch: RegistrationPatch) {
  return applyStaffChange(ctx, id, { status: patch.status, rsvp: patch.rsvp, answers: patch.answers });
}

/** `POST /registrations/{id}/check-in`: any registration but a cancelled one (walk-ins too). */
export function checkIn(ctx: ServiceContext, id: string) {
  return applyStaffChange(ctx, id, { checkIn: true });
}

/** `POST /registrations/{id}/undo-check-in`: back to registered. */
export function undoCheckIn(ctx: ServiceContext, id: string) {
  return applyStaffChange(ctx, id, { checkIn: false });
}

// ── Create and delete ────────────────────────────────────────────────────

/** Columns of a new registration in `status`. */
export function newRegistrationColumns(status: RegistrationStatus, now: Date): RegistrationValues {
  return {
    status,
    waitlistedAt: status === "waitlisted" ? now : null,
    checkedInAt: status === "attended" ? now : null,
    cancelledAt: status === "cancelled" ? now : null,
    confirmedAt: status === "pending" ? null : now,
    registeredAt: now,
  };
}

/** A new registration's id and the hash of its manage link (derived from the id). */
export function newRegistrationId() {
  const id = randomUUID();
  return { id, manageTokenHash: tokenHash(manageToken(id)) };
}

/**
 * `POST /events/{id}/registrations`: staff add a contact they can read.
 * A full event waitlists a new `registered` registration when it has a
 * waitlist and refuses it (409) otherwise.
 */
export async function createRegistration(
  ctx: ServiceContext,
  eventId: string,
  input: RegistrationCreate,
): Promise<Registration> {
  requireWriter(ctx);
  requireScope(ctx, "contacts:read");
  const actorNow = actorOf(ctx.principal);
  const id = await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "event", eventId, "write", tx);
    try {
      await requireAccess(ctx, "contact", input.contactId, "read", tx);
    } catch (error) {
      if (error instanceof AppError)
        throw new AppError(422, "validation_error", "Choose a contact you can see", {
          contactId: ["Choose a contact you can see"],
        });
      throw error;
    }
    const event = await lockEvent(tx, eventId);
    const [existing] = await tx
      .select({ id: eventRegistrations.id })
      .from(eventRegistrations)
      .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.contactId, input.contactId)));
    if (existing) throw conflict("This contact already has a registration for this event");
    let status: RegistrationStatus = input.status ?? "registered";
    if (status === "registered") {
      const decision = await decidePlace(tx, event);
      if (decision === "full") throw conflict("The event is full and has no waitlist");
      status = decision;
    }
    const questions = await loadQuestions(tx, eventId);
    const answers = input.answers ? mergeAnswers(questions, {}, input.answers) : {};
    const now = new Date();
    const ids = newRegistrationId();
    const [row] = await tx
      .insert(eventRegistrations)
      .values({
        ...ids,
        eventId,
        contactId: input.contactId,
        ...newRegistrationColumns(status, now),
        rsvp: input.rsvp ?? null,
        answers,
        source: ctx.principal.kind === "api_key" ? "api" : "staff",
        locale: event.locale,
      })
      .returning();
    await registrationActivity(tx, {
      registration: row!,
      event,
      title: CREATED_TITLES[status],
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "create",
      entityType: "event_registration",
      entityId: row!.id,
      changes: { eventId, contactId: input.contactId, status, source: row!.source },
    });
    await emitRegistrationChange(tx, row!.id, null, status);
    if (input.notify && (status === "registered" || status === "waitlisted")) {
      await sendRegistrantMail(tx, status, event, row!);
    }
    return row!.id;
  });
  return (await registrationRepresentation(ctx.db, id))!;
}

/** `DELETE /registrations/{id}`: removes it for good; a freed place moves the waitlist up. */
export async function deleteRegistration(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  await ctx.db.transaction(async (tx) => {
    const located = await locateRegistration(ctx, tx, id, "write");
    const event = await lockEvent(tx, located.eventId);
    const current = await lockRegistration(tx, id);
    const before = await registrationRepresentation(tx, id);
    await tx.delete(eventRegistrations).where(eq(eventRegistrations.id, id));
    await registrationActivity(tx, {
      registration: current,
      event,
      title: "Registration removed",
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "delete",
      entityType: "event_registration",
      entityId: id,
      changes: { eventId: event.id, contactId: current.contactId, status: current.status },
    });
    if (before && current.status !== "pending") {
      await emitEvent(tx, "event.registration_updated", { ...before, deleted: true });
    }
    if (holdsPlace(current.status)) await promoteWaitlisted(tx, event, actorNow);
  });
}

// ── Export ───────────────────────────────────────────────────────────────

/**
 * `POST /events/{id}/registrations/export`: the (filtered) registrations as
 * CSV with one column per question. Contacts you can't read are left out.
 * At most EXPORT_ROW_LIMIT rows, larger sets are refused. Audited. Viewers
 * can't export.
 */
export async function exportRegistrations(
  ctx: ServiceContext,
  eventId: string,
  input: RegistrationExport,
): Promise<{ csv: string; filename: string; rowCount: number }> {
  requireScope(ctx, READ_SCOPE);
  if (!roleAtLeast(ctx.principal.role, "member")) throw forbidden("Viewers can't export registrations");
  await requireAccess(ctx, "event", eventId, "read");
  const [event] = await ctx.db.select().from(events).where(eq(events.id, eventId));
  if (!event) throw notFound();
  const where = listWhere(ctx, eventId, input);
  const total = await countMatching(ctx.db, where);
  if (total > EXPORT_ROW_LIMIT) {
    const message = `This view has ${total} registrations; exports are limited to ${EXPORT_ROW_LIMIT}. Narrow the search or filter first.`;
    throw validationError({ _: [message] }, message);
  }
  const questions = await loadQuestions(ctx.db, eventId);
  const rows = await selectRegistrations(ctx.db, where).orderBy(
    asc(eventRegistrations.registeredAt),
    asc(eventRegistrations.id),
  );
  const date = (value: Date | null) => (value ? value.toISOString() : "");
  const labels = STATUS_LABELS.en;
  const data = rows.map(({ registration: r, firstName, lastName, email }) => [
    guardFormula(firstName ?? ""),
    guardFormula(lastName ?? ""),
    guardFormula(email ?? ""),
    labels[r.status],
    r.rsvp ?? "",
    date(r.invitedAt),
    date(r.registeredAt),
    date(r.confirmedAt),
    date(r.checkedInAt),
    date(r.cancelledAt),
    r.source,
    r.unverifiedMatch ? "Yes" : "No",
    ...questions.map((question) => guardFormula(answerText(question, (r.answers as Answers)[question.key]))),
  ]);
  const csv = Papa.unparse(
    {
      fields: [
        "First name",
        "Last name",
        "Email",
        "Status",
        "RSVP",
        "Invited",
        "Registered",
        "Confirmed",
        "Checked in",
        "Cancelled",
        "Source",
        "Unverified email match",
        ...questions.map((question) => guardFormula(question.label)),
      ],
      data,
    },
    { newline: "\r\n" },
  );
  await audit(ctx.db, ctx, {
    action: "export",
    entityType: "event",
    entityId: eventId,
    changes: {
      kind: "registrations",
      rowCount: data.length,
      q: input.q ?? null,
      status: input.status ?? null,
    },
  });
  return {
    csv,
    filename: `registrations-${event.slug}-${new Date().toISOString().slice(0, 10)}.csv`,
    rowCount: data.length,
  };
}
