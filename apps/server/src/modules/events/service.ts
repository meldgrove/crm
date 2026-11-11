import { grantCreatorAccess } from "../../access/records";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  RESERVED_SLUGS,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  slugify,
  type Event,
  type EventClone,
  type EventCreate,
  type EventPatch,
  type EventStatus,
} from "@crm/shared/api/events";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import { isLocale } from "@crm/shared/locales";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import {
  contacts,
  eventEmailSchedules,
  eventInvitations,
  eventRegistrationFields,
  eventRegistrations,
  eventSessions,
  events,
  teams,
  users,
} from "../../db/schema";
import {
  actorOf,
  createdByColumns,
  systemPrincipal,
  updatedByColumns,
  type Principal,
} from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { getSettings } from "../../core/settings";
import { sanitizeRichText } from "../../core/sanitize";
import { refreshSearchText } from "../../core/search-text";
import { assertFieldsWritable } from "../../access/fields";
import { filterAccessible, loadGrants, requireAccess } from "../../access/records";
import { accessWhere, levelFor, roleAllows } from "../../access/rule";
import { AppError, conflict, fieldError, forbidden, notFound, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { lockDefinitionsShared } from "../../records/locks";
import { isValidTimeZone } from "../../records/sql";
import { ensureTags } from "../../records/tags";
import { notifyOwnerChange } from "../notifications/notify";
import { promoteWaitlisted } from "./capacity";
import { eventPublicUrl } from "./links";
import {
  countRegistrations,
  freePlaces,
  loadEventRow,
  lockEvent,
  placesTaken,
  registrationState,
  type EventRow,
} from "./model";

/**
 * Events: create, read, change, delete and restore, bulk actions, copies and
 * status changes. Every write runs in one transaction with its audit entry,
 * timeline entry and webhook event.
 */

type EventValues = Partial<typeof events.$inferInsert>;

export const READ_SCOPE = "events:read" as const;
export const WRITE_SCOPE = "events:write" as const;

// ── Representation ───────────────────────────────────────────────────────

function actor(kind: string, id: string | null, label: string | null): Actor {
  return {
    kind: (ACTOR_KINDS as readonly string[]).includes(kind) ? (kind as ActorKind) : "unknown",
    id,
    label,
  };
}

async function principalRef(db: DbOrTx, kind: "user" | "team", id: string | null) {
  if (!id) return null;
  const table = kind === "user" ? users : teams;
  const [row] = await db.select({ id: table.id, label: table.name }).from(table).where(eq(table.id, id));
  return row ?? null;
}

/** SQL on `contacts`: the principal can read the contact (active ones only). */
export function readableContact(principal: Principal) {
  return and(
    isNull(contacts.deletedAt),
    accessWhere(
      principal,
      "contact",
      { id: contacts.id, ownerId: contacts.ownerId, teamId: contacts.teamId },
      "read",
    ),
  );
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

export async function loadSessions(db: DbOrTx, eventId: string) {
  return db
    .select()
    .from(eventSessions)
    .where(eq(eventSessions.eventId, eventId))
    .orderBy(asc(eventSessions.displayOrder), asc(eventSessions.startAt), asc(eventSessions.id));
}

export async function loadQuestions(db: DbOrTx, eventId: string) {
  return db
    .select()
    .from(eventRegistrationFields)
    .where(eq(eventRegistrationFields.eventId, eventId))
    .orderBy(asc(eventRegistrationFields.displayOrder), asc(eventRegistrationFields.label));
}

export function presentSession(row: typeof eventSessions.$inferSelect) {
  return {
    id: row.id,
    eventId: row.eventId,
    title: row.title,
    description: row.description,
    startAt: row.startAt.toISOString(),
    endAt: iso(row.endAt),
    location: row.location,
    speakers: row.speakers,
    displayOrder: row.displayOrder,
  };
}

export function presentQuestion(row: typeof eventRegistrationFields.$inferSelect) {
  return {
    id: row.id,
    eventId: row.eventId,
    key: row.key,
    label: row.label,
    type: row.type,
    options: row.options,
    isRequired: row.isRequired,
    displayOrder: row.displayOrder,
  };
}

/** The API representation of an event for a principal holding `access`. */
export async function presentEvent(
  db: DbOrTx,
  principal: Principal,
  row: EventRow,
  access: AccessLevel,
): Promise<Event> {
  const taken = await placesTaken(db, row.id);
  const free = freePlaces(row, taken);
  return {
    id: row.id,
    version: row.version,
    access,
    owner: await principalRef(db, "user", row.ownerId),
    team: await principalRef(db, "team", row.teamId),
    tags: row.tags,
    customFields: row.customFields,
    createdBy: actor(row.createdByKind, row.createdById, row.createdByLabel),
    updatedBy: actor(row.updatedByKind, row.updatedById, row.updatedByLabel),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    title: row.title,
    slug: row.slug,
    summary: row.summary,
    description: row.description,
    eventType: row.eventType,
    status: row.status,
    startAt: row.startAt.toISOString(),
    endAt: iso(row.endAt),
    timeZone: row.timeZone,
    locale: isLocale(row.locale) ? row.locale : "en",
    locationName: row.locationName,
    locationAddress: row.locationAddress,
    isOnline: row.isOnline,
    onlineUrl: row.onlineUrl,
    capacity: row.capacity,
    registrationOpen: row.registrationOpen,
    registrationDeadline: iso(row.registrationDeadline),
    waitlistEnabled: row.waitlistEnabled,
    requireConfirmation: row.requireConfirmation,
    isListed: row.isListed,
    coverImageUrl: row.coverImageUrl,
    publicUrl: eventPublicUrl(row.slug),
    registrationState: registrationState(row, taken),
    placesTaken: taken,
    placesLeft: Number.isFinite(free) ? free : null,
    counts: await countRegistrations(
      db,
      and(eq(eventRegistrations.eventId, row.id), readableContact(principal)),
    ),
    sessions: (await loadSessions(db, row.id)).map(presentSession),
    registrationFields: (await loadQuestions(db, row.id)).map(presentQuestion),
    deletedAt: iso(row.deletedAt),
  };
}

/** The representation webhooks carry: everything, as the system sees it. */
export function eventRepresentation(db: DbOrTx, row: EventRow): Promise<Event> {
  return presentEvent(db, systemPrincipal(), row, "manage");
}

async function levelOnAnyEvent(db: DbOrTx, principal: Principal, row: EventRow): Promise<AccessLevel | null> {
  return levelFor(principal, {
    ownerId: row.ownerId,
    teamId: row.teamId,
    grants: await loadGrants(db, "event", row.id),
  });
}

/** `GET /events/{id}`. Administrators can also read deleted events. */
export async function getEvent(ctx: ServiceContext, id: string): Promise<Event> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadEventRow(ctx.db, id, { includeDeleted: ctx.principal.role === "admin" });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "event", id, "read");
  return presentEvent(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

export function requireWriter(ctx: ServiceContext) {
  requireScope(ctx, WRITE_SCOPE);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
}

const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

const toDate = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null ? null : new Date(value);

function cleanUrl(field: string, value: string | null | undefined) {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) throw fieldError(field, "Enter an address that starts with https://");
  return trimmed;
}

/** Core values present in the input, normalized (trimmed, sanitized, dates parsed). */
function coreValues(input: EventCreate | EventPatch): EventValues {
  const values: EventValues = {};
  if (input.title !== undefined) values.title = input.title.trim();
  for (const key of ["summary", "eventType", "locationName", "locationAddress"] as const) {
    const value = cleanText(input[key]);
    if (value !== undefined) values[key] = value;
  }
  if (input.description !== undefined) {
    const html = input.description === null ? "" : sanitizeRichText(input.description);
    values.description = html.replace(/<p>\s*<\/p>/g, "").trim() ? html : null;
  }
  const dates = ["startAt", "endAt", "registrationDeadline"] as const;
  for (const key of dates) {
    const value = toDate(input[key]);
    if (value !== undefined) (values as Record<string, unknown>)[key] = value;
  }
  if (input.timeZone !== undefined) {
    if (!isValidTimeZone(input.timeZone)) throw fieldError("timeZone", "Choose a valid time zone");
    values.timeZone = input.timeZone;
  }
  if (input.locale !== undefined) values.locale = input.locale;
  for (const key of [
    "isOnline",
    "registrationOpen",
    "waitlistEnabled",
    "requireConfirmation",
    "isListed",
  ] as const) {
    if (input[key] !== undefined) values[key] = input[key];
  }
  if (input.onlineUrl !== undefined) values.onlineUrl = cleanUrl("onlineUrl", input.onlineUrl);
  if (input.coverImageUrl !== undefined)
    values.coverImageUrl = cleanUrl("coverImageUrl", input.coverImageUrl);
  if (input.capacity !== undefined) values.capacity = input.capacity;
  if (input.ownerId !== undefined) values.ownerId = input.ownerId;
  if (input.teamId !== undefined) values.teamId = input.teamId;
  return values;
}

function checkDates(startAt: Date, endAt: Date | null | undefined) {
  if (endAt && endAt.getTime() < startAt.getTime()) throw fieldError("endAt", "The end is before the start");
}

export function checkSlug(slug: string) {
  if (!slug || slug.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(slug)) {
    throw fieldError("slug", "Use lowercase letters, digits and single hyphens (e.g. summer-fair-2027)");
  }
  if ((RESERVED_SLUGS as readonly string[]).includes(slug))
    throw fieldError("slug", "This address is reserved");
}

/** Serializes slug choices, so two events never pick the same free slug. */
async function lockSlugs(db: DbOrTx) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('event-slugs'))`);
}

async function slugTaken(db: DbOrTx, slug: string, exceptId?: string) {
  const [row] = await db
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.slug, slug), isNull(events.deletedAt), exceptId ? ne(events.id, exceptId) : undefined),
    )
    .limit(1);
  return Boolean(row) || (RESERVED_SLUGS as readonly string[]).includes(slug);
}

/** `base`, or `base-2`, `base-3`, … whichever is free among active events. */
export async function freeSlug(db: DbOrTx, base: string, exceptId?: string): Promise<string> {
  const stem = base.slice(0, SLUG_MAX_LENGTH - 6).replace(/-+$/, "") || "event";
  if (!(await slugTaken(db, stem, exceptId))) return stem;
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${stem}-${suffix}`;
    if (!(await slugTaken(db, candidate, exceptId))) return candidate;
  }
  return `${stem}-${randomUUID().slice(0, 8)}`;
}

async function assertSlugFree(db: DbOrTx, slug: string, exceptId?: string) {
  if (await slugTaken(db, slug, exceptId)) {
    throw new AppError(409, "conflict", "Another event uses this address", {
      slug: ["Another event uses this address"],
    });
  }
}

async function assertOwnerAndTeam(
  db: DbOrTx,
  ownerId: string | null | undefined,
  teamId: string | null | undefined,
) {
  const fields: Record<string, string[]> = {};
  if (ownerId) {
    const [owner] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, ownerId), eq(users.isActive, true)));
    if (!owner) fields.ownerId = ["Choose an active user"];
  }
  if (teamId) {
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, teamId), isNull(teams.archivedAt)));
    if (!team) fields.teamId = ["Choose a team that is not archived"];
  }
  if (Object.keys(fields).length > 0) throw validationError(fields);
}

const isEmptyValue = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Audit snapshot of the stored fields. */
function snapshot(row: EventRow): Record<string, unknown> {
  const { searchText: _searchText, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => !isEmptyValue(value)));
}

async function eventActivity(db: DbOrTx, ctx: ServiceContext, eventId: string, title: string) {
  await addActivity(db, {
    entityType: "event",
    entityId: eventId,
    type: "system",
    title,
    actor: actorOf(ctx.principal),
  });
}

/** Unique-violation of the active slug index (a race the advisory lock did not cover). */
function isSlugViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string; constraint?: string } })?.cause ?? error;
  const pg = cause as { code?: string; constraint?: string };
  return pg?.code === "23505" && pg.constraint === "idx_events_slug_active";
}

async function withSlugGuard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isSlugViolation(error)) {
      throw new AppError(409, "conflict", "Another event uses this address", {
        slug: ["Another event uses this address"],
      });
    }
    throw error;
  }
}

// ── Create ───────────────────────────────────────────────────────────────

/** `POST /events`. */
export async function createEvent(ctx: ServiceContext, input: EventCreate): Promise<Event> {
  requireWriter(ctx);
  const values = coreValues(input);
  checkDates(values.startAt!, values.endAt);
  if (input.slug !== undefined && input.slug !== "") checkSlug(input.slug);
  if (values.ownerId === undefined && ctx.principal.kind === "user") values.ownerId = ctx.principal.id;
  const settings = await getSettings(ctx.db);
  values.timeZone ??= isValidTimeZone(settings.defaultTimeZone) ? settings.defaultTimeZone : "UTC";
  values.locale ??= settings.defaultLocale;
  const actorNow = actorOf(ctx.principal);
  const row = await withSlugGuard(() =>
    ctx.db.transaction(async (tx) => {
      await lockDefinitionsShared(tx, "event");
      const definitions = await loadCustomDefinitions(tx, "event");
      const custom = applyCustomValues(definitions, input.customFields, {}, "create");
      const written = [
        ...Object.keys(values).filter(
          (key) =>
            !isEmptyValue(values[key as keyof EventValues]) &&
            !(key === "ownerId" && input.ownerId === undefined) &&
            !(key === "timeZone" && input.timeZone === undefined) &&
            !(key === "locale" && input.locale === undefined),
        ),
        ...(input.slug ? ["slug"] : []),
        ...(input.tags?.length ? ["tags"] : []),
        ...custom.changed,
      ];
      await assertFieldsWritable(tx, ctx.principal, "event", written);
      await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
      await lockSlugs(tx);
      let slug: string;
      if (input.slug) {
        await assertSlugFree(tx, input.slug);
        slug = input.slug;
      } else {
        slug = await freeSlug(tx, slugify(values.title!));
      }
      const [created] = await tx
        .insert(events)
        .values({
          ...values,
          title: values.title!,
          startAt: values.startAt!,
          timeZone: values.timeZone!,
          slug,
          tags: await ensureTags(tx, input.tags ?? []),
          customFields: custom.values,
          ...createdByColumns(actorNow),
        })
        .returning();
      await refreshSearchText(tx, "event", [created!.id]);
      await grantCreatorAccess(tx, ctx, "event", created!.id);
      await eventActivity(tx, ctx, created!.id, "Event created");
      await audit(tx, ctx, {
        action: "create",
        entityType: "event",
        entityId: created!.id,
        changes: snapshot(created!),
      });
      await notifyOwnerChange(tx, ctx, {
        entityType: "event",
        entityId: created!.id,
        title: created!.title,
        previousOwnerId: null,
        newOwnerId: created!.ownerId,
      });
      await emitEvent(tx, "event.created", await eventRepresentation(tx, created!));
      return created!;
    }),
  );
  const level = await levelOnAnyEvent(ctx.db, ctx.principal, row);
  return presentEvent(ctx.db, ctx.principal, row, level ?? "read");
}

// ── Update ───────────────────────────────────────────────────────────────

function staleVersion() {
  return conflict("This event was changed by someone else. Reload it and try again.");
}

/** `PATCH /events/{id}`: changes the fields present in the patch. */
export async function updateEvent(ctx: ServiceContext, id: string, patch: EventPatch): Promise<Event> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const row = await withSlugGuard(() =>
    ctx.db.transaction(async (tx) => {
      const level = await requireAccess(ctx, "event", id, "write", tx);
      await lockDefinitionsShared(tx, "event");
      const current = await lockEvent(tx, id);
      if (patch.version !== undefined && patch.version !== current.version) throw staleVersion();
      const values = coreValues(patch);
      if (values.title === "") throw fieldError("title", "Enter a title");
      if (patch.slug !== undefined) {
        checkSlug(patch.slug);
        values.slug = patch.slug;
      }
      if (patch.tags !== undefined) values.tags = await ensureTags(tx, patch.tags);
      const definitions = await loadCustomDefinitions(tx, "event");
      const custom = applyCustomValues(definitions, patch.customFields, current.customFields, "update");
      const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
      const coreChanged = Object.keys(changes);
      for (const fieldKey of custom.changed) {
        const key = customKeyOf(fieldKey)!;
        changes[fieldKey] = [current.customFields[key] ?? null, custom.values[key] ?? null];
      }
      if (custom.changed.length > 0) values.customFields = custom.values;
      if (Object.keys(changes).length === 0) return current;
      if ((changes.ownerId || changes.teamId) && !levelAtLeast(level, "manage")) {
        throw forbidden("Only people who manage this event can change its owner or team");
      }
      await assertFieldsWritable(tx, ctx.principal, "event", [...coreChanged, ...custom.changed]);
      checkDates(
        values.startAt ?? current.startAt,
        values.endAt !== undefined ? values.endAt : current.endAt,
      );
      if (changes.slug) {
        await lockSlugs(tx);
        await assertSlugFree(tx, values.slug!, id);
      }
      if (changes.ownerId || changes.teamId) await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
      const [updated] = await tx
        .update(events)
        .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
        .where(eq(events.id, id))
        .returning();
      await refreshSearchText(tx, "event", [id]);
      await audit(tx, ctx, { action: "update", entityType: "event", entityId: id, changes });
      await notifyOwnerChange(tx, ctx, {
        entityType: "event",
        entityId: id,
        title: updated!.title,
        previousOwnerId: current.ownerId,
        newOwnerId: updated!.ownerId,
      });
      // More places (or none limited any more): the waitlist moves up.
      if (changes.capacity || changes.endAt || changes.startAt) {
        await promoteWaitlisted(tx, updated!, actorNow);
      }
      await emitEvent(tx, "event.updated", await eventRepresentation(tx, updated!));
      return updated!;
    }),
  );
  const after = await levelOnAnyEvent(ctx.db, ctx.principal, row);
  return presentEvent(ctx.db, ctx.principal, row, after ?? "read");
}

/** Records a change of an event's sessions or questions: attribution, audit, webhook. */
export async function touchEvent(
  tx: DbOrTx,
  ctx: ServiceContext,
  eventId: string,
  changes: Record<string, unknown>,
) {
  const [row] = await tx
    .update(events)
    .set(updatedByColumns(actorOf(ctx.principal)))
    .where(eq(events.id, eventId))
    .returning();
  await audit(tx, ctx, { action: "update", entityType: "event", entityId: eventId, changes });
  await emitEvent(tx, "event.updated", await eventRepresentation(tx, row!));
}

// ── Status ───────────────────────────────────────────────────────────────

const TRANSITION_TITLES: Record<EventStatus, string> = {
  draft: "Event unpublished",
  published: "Event published",
  cancelled: "Event cancelled",
  completed: "Event completed",
};

/** Stops pending reminders and invitations of an event (deleted or cancelled). */
async function stopPendingMail(tx: DbOrTx, eventId: string, reason: string, kinds?: string[]) {
  await tx
    .update(eventEmailSchedules)
    .set({ status: "cancelled", lastError: reason, updatedAt: new Date() })
    .where(
      and(
        eq(eventEmailSchedules.eventId, eventId),
        eq(eventEmailSchedules.status, "pending"),
        kinds
          ? inArray(eventEmailSchedules.kind, kinds as ("invitation" | "reminder" | "followup")[])
          : undefined,
      ),
    );
  await tx
    .update(eventInvitations)
    .set({ status: "cancelled", lastError: reason, finishedAt: new Date() })
    .where(
      and(eq(eventInvitations.eventId, eventId), inArray(eventInvitations.status, ["pending", "running"])),
    );
}

/**
 * `POST /events/{id}/publish|unpublish|cancel|complete`. Publishing needs a
 * title, a start and a valid address; cancelling also stops pending
 * invitations and reminders (follow-ups stay, e.g. to explain the cancellation).
 */
export async function setEventStatus(
  ctx: ServiceContext,
  id: string,
  status: EventStatus,
  version?: number,
): Promise<Event> {
  requireWriter(ctx);
  const row = await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "event", id, "write", tx);
    const current = await lockEvent(tx, id);
    if (version !== undefined && version !== current.version) throw staleVersion();
    if (current.status === status) return current;
    if (status === "published") {
      const fields: Record<string, string[]> = {};
      if (!current.title.trim()) fields.title = ["Enter a title before publishing"];
      if (!current.startAt) fields.startAt = ["Set a start date before publishing"];
      if (!current.slug || !SLUG_PATTERN.test(current.slug))
        fields.slug = ["Set a valid address before publishing"];
      if (Object.keys(fields).length > 0) throw validationError(fields, Object.values(fields)[0]![0]!);
    }
    const [updated] = await tx
      .update(events)
      .set({ status, version: current.version + 1, ...updatedByColumns(actorOf(ctx.principal)) })
      .where(eq(events.id, id))
      .returning();
    if (status === "cancelled") {
      await stopPendingMail(tx, id, "The event was cancelled", ["invitation", "reminder"]);
    }
    await eventActivity(tx, ctx, id, TRANSITION_TITLES[status]);
    await audit(tx, ctx, {
      action: "update",
      entityType: "event",
      entityId: id,
      changes: { status: [current.status, status] },
    });
    await emitEvent(tx, "event.updated", await eventRepresentation(tx, updated!));
    return updated!;
  });
  const level = await levelOnAnyEvent(ctx.db, ctx.principal, row);
  return presentEvent(ctx.db, ctx.principal, row, level ?? "read");
}

// ── Delete and restore ───────────────────────────────────────────────────

async function softDelete(tx: DbOrTx, ctx: ServiceContext, id: string) {
  const [row] = await tx
    .update(events)
    .set({
      deletedAt: new Date(),
      version: sql`${events.version} + 1`,
      ...updatedByColumns(actorOf(ctx.principal)),
    })
    .where(and(eq(events.id, id), isNull(events.deletedAt)))
    .returning();
  if (!row) throw notFound();
  await stopPendingMail(tx, id, "The event was deleted");
  await audit(tx, ctx, { action: "delete", entityType: "event", entityId: id });
  await emitEvent(tx, "event.deleted", await eventRepresentation(tx, row));
}

/** `DELETE /events/{id}`: soft delete (manage access). Pending emails and invitations stop. */
export async function deleteEvent(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "event", id, "manage", tx);
    await softDelete(tx, ctx, id);
  });
}

/**
 * `POST /events/{id}/restore` (manage access on the deleted event). When
 * another event took its address meanwhile, the restored one gets a free variant.
 */
export async function restoreEvent(ctx: ServiceContext, id: string): Promise<Event> {
  requireWriter(ctx);
  const row = await ctx.db.transaction(async (tx) => {
    const current = await loadEventRow(tx, id, { includeDeleted: true, lock: true });
    const level = await levelOnAnyEvent(tx, ctx.principal, current);
    if (!level) throw notFound();
    if (!levelAtLeast(level, "manage")) throw forbidden();
    if (!current.deletedAt) return current;
    await lockSlugs(tx);
    const slug = (await slugTaken(tx, current.slug, id))
      ? await freeSlug(tx, current.slug, id)
      : current.slug;
    const [restored] = await tx
      .update(events)
      .set({
        deletedAt: null,
        slug,
        version: current.version + 1,
        ...updatedByColumns(actorOf(ctx.principal)),
      })
      .where(eq(events.id, id))
      .returning();
    await refreshSearchText(tx, "event", [id]);
    await audit(tx, ctx, {
      action: "restore",
      entityType: "event",
      entityId: id,
      changes: slug !== current.slug ? { slug: [current.slug, slug] } : {},
    });
    await emitEvent(tx, "event.updated", await eventRepresentation(tx, restored!));
    return restored!;
  });
  return presentEvent(ctx.db, ctx.principal, row, "manage");
}

// ── Bulk ─────────────────────────────────────────────────────────────────

/**
 * `POST /events/bulk`: tags need write access, owner, team and delete need
 * manage access. Events without that access are skipped.
 */
export async function bulkEvents(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
  requireWriter(ctx);
  const ids = [...new Set(input.ids)];
  const action = input.action;
  const needs: AccessLevel = action.type === "add_tags" || action.type === "remove_tags" ? "write" : "manage";
  const fieldKey =
    action.type === "set_owner"
      ? "ownerId"
      : action.type === "set_team"
        ? "teamId"
        : action.type === "delete"
          ? null
          : "tags";
  if (fieldKey) await assertFieldsWritable(ctx.db, ctx.principal, "event", [fieldKey]);
  const allowed = await filterAccessible(ctx, "event", ids, needs);
  const actorNow = actorOf(ctx.principal);
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    if (action.type === "set_owner") await assertOwnerAndTeam(tx, action.ownerId, undefined);
    if (action.type === "set_team") await assertOwnerAndTeam(tx, undefined, action.teamId);
    const tagNames = action.type === "add_tags" ? await ensureTags(tx, action.tags) : [];
    for (const id of ids) {
      if (!allowed.has(id)) continue;
      if (action.type === "delete") {
        await softDelete(tx, ctx, id);
        updated++;
        continue;
      }
      const current = await lockEvent(tx, id);
      const values: EventValues = {};
      if (action.type === "add_tags") {
        const lower = new Set(current.tags.map((tag) => tag.toLowerCase()));
        values.tags = [...current.tags, ...tagNames.filter((tag) => !lower.has(tag.toLowerCase()))];
      } else if (action.type === "remove_tags") {
        const remove = new Set(action.tags.map((tag) => tag.trim().toLowerCase()));
        values.tags = current.tags.filter((tag) => !remove.has(tag.toLowerCase()));
      } else if (action.type === "set_owner") {
        values.ownerId = action.ownerId;
      } else {
        values.teamId = action.teamId;
      }
      const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
      updated++;
      if (Object.keys(changes).length === 0) continue;
      const [row] = await tx
        .update(events)
        .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
        .where(eq(events.id, id))
        .returning();
      await audit(tx, ctx, {
        action: "update",
        entityType: "event",
        entityId: id,
        changes: { ...changes, bulk: true },
      });
      await notifyOwnerChange(tx, ctx, {
        entityType: "event",
        entityId: id,
        title: row!.title,
        previousOwnerId: current.ownerId,
        newOwnerId: row!.ownerId,
      });
      await emitEvent(tx, "event.updated", await eventRepresentation(tx, row!));
    }
  });
  return { updated, skipped: ids.filter((id) => !allowed.has(id)) };
}

// ── Copy ─────────────────────────────────────────────────────────────────

/**
 * `POST /events/{id}/clone`: a new draft with the event's settings, sessions
 * and questions (same keys), moved to `startAt` when given. Registrations,
 * emails and sharing are not copied; the person copying owns the copy.
 */
export async function cloneEvent(ctx: ServiceContext, id: string, input: EventClone): Promise<Event> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "event", id, "read", tx);
    const source = await loadEventRow(tx, id);
    const shift = input.startAt ? new Date(input.startAt).getTime() - source.startAt.getTime() : 0;
    const moved = (value: Date | null) => (value ? new Date(value.getTime() + shift) : null);
    const title = input.title?.trim() || `${source.title} (copy)`;
    const ownerId = ctx.principal.kind === "user" ? ctx.principal.id : source.ownerId;
    await lockDefinitionsShared(tx, "event");
    await assertFieldsWritable(tx, ctx.principal, "event", [
      ...Object.keys(source.customFields).map((key) => `custom.${key}`),
      ...(source.tags.length ? ["tags"] : []),
    ]);
    await lockSlugs(tx);
    const {
      id: _id,
      slug: _slug,
      searchText: _searchText,
      version: _version,
      deletedAt: _deletedAt,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...copied
    } = source;
    const [created] = await tx
      .insert(events)
      .values({
        ...copied,
        title,
        slug: await freeSlug(tx, slugify(title)),
        status: "draft",
        startAt: moved(source.startAt)!,
        endAt: moved(source.endAt),
        registrationDeadline: moved(source.registrationDeadline),
        ownerId,
        ...createdByColumns(actorNow),
      })
      .returning();
    const sessions = await loadSessions(tx, id);
    if (sessions.length > 0) {
      await tx.insert(eventSessions).values(
        sessions.map(({ id: _sessionId, createdAt: _at, ...session }) => ({
          ...session,
          eventId: created!.id,
          startAt: moved(session.startAt)!,
          endAt: moved(session.endAt),
        })),
      );
    }
    const questions = await loadQuestions(tx, id);
    if (questions.length > 0) {
      await tx
        .insert(eventRegistrationFields)
        .values(questions.map(({ id: _questionId, ...question }) => ({ ...question, eventId: created!.id })));
    }
    await refreshSearchText(tx, "event", [created!.id]);
    await grantCreatorAccess(tx, ctx, "event", created!.id);
    await eventActivity(tx, ctx, created!.id, `Event copied from ${source.title}`);
    await audit(tx, ctx, {
      action: "create",
      entityType: "event",
      entityId: created!.id,
      changes: { ...snapshot(created!), copiedFrom: id },
    });
    await notifyOwnerChange(tx, ctx, {
      entityType: "event",
      entityId: created!.id,
      title: created!.title,
      previousOwnerId: null,
      newOwnerId: created!.ownerId,
    });
    await emitEvent(tx, "event.created", await eventRepresentation(tx, created!));
    return created!;
  });
  const level = await levelOnAnyEvent(ctx.db, ctx.principal, row);
  return presentEvent(ctx.db, ctx.principal, row, level ?? "read");
}

/** The event row for an access-checked operation on its parts (sessions, questions, …). */
export async function eventForWrite(ctx: ServiceContext, tx: DbOrTx, eventId: string): Promise<EventRow> {
  requireWriter(ctx);
  await requireAccess(ctx, "event", eventId, "write", tx);
  return lockEvent(tx, eventId);
}

export async function eventForRead(ctx: ServiceContext, eventId: string): Promise<EventRow> {
  requireScope(ctx, READ_SCOPE);
  await requireAccess(ctx, "event", eventId, "read");
  return loadEventRow(ctx.db, eventId);
}
