import { grantCreatorAccess } from "../../access/records";
import { and, eq, isNull, sql } from "drizzle-orm";
import type {
  Meeting,
  MeetingCreate,
  MeetingOrganizationsInput,
  MeetingParticipant,
  MeetingParticipantsInput,
  MeetingPatch,
} from "@crm/shared/api/meetings";
import { MAX_MEETING_ORGANIZATIONS, MAX_MEETING_PARTICIPANTS } from "@crm/shared/api/meetings";
import type { BulkAction, BulkResult, Ref } from "@crm/shared/api/records";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import type { ShareableType } from "@crm/shared/entities";
import { contactName } from "@crm/shared/format";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import { meetingOrganizations, meetingParticipants, meetings, teams, users } from "../../db/schema";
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
import { refreshSearchText } from "../../core/search-text";
import { sanitizeRichText } from "../../core/sanitize";
import { assertFieldsWritable } from "../../access/fields";
import {
  filterAccessible,
  loadGrants,
  requireAccess,
  SHAREABLE_TABLES,
  visibleWhere,
} from "../../access/records";
import { levelFor, roleAllows } from "../../access/rule";
import { conflict, fieldError, forbidden, notFound, validationError } from "../../http/errors";
import { readableBy } from "../../records/sql";
import { notifyOwnerChange } from "../notifications/notify";
import { syncMeetingActivities } from "./activities";

/**
 * Meetings: create, read, change, delete and restore, bulk actions,
 * participants and organizations. Every write runs in one transaction with
 * its audit entry, timeline entries and webhook event; the meeting's
 * activities on linked records follow every change (activities.ts).
 */

export type MeetingRow = typeof meetings.$inferSelect;
type MeetingValues = Partial<typeof meetings.$inferInsert>;

const WRITE_SCOPE = "meetings:write" as const;
const READ_SCOPE = "meetings:read" as const;

// ── Representation ───────────────────────────────────────────────────────

function actor(kind: string, id: string | null, label: string | null): Actor {
  return {
    kind: (ACTOR_KINDS as readonly string[]).includes(kind) ? (kind as ActorKind) : "unknown",
    id,
    label,
  };
}

async function principalRef(db: DbOrTx, kind: "user" | "team", id: string | null): Promise<Ref | null> {
  if (!id) return null;
  const table = kind === "user" ? users : teams;
  const [row] = await db.select({ id: table.id, label: table.name }).from(table).where(eq(table.id, id));
  return row ?? null;
}

type ParticipantRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
};

/** Participants of a meeting the principal can read, in the order they were added. */
export async function participantsOf(
  db: DbOrTx,
  principal: Principal,
  meetingId: string,
): Promise<MeetingParticipant[]> {
  const result = await db.execute<ParticipantRow>(sql`
    select r.id, r.first_name, r.last_name, r.email
    from meeting_participants l join contacts r on r.id = l.contact_id
    where l.meeting_id = ${meetingId}::uuid and r.deleted_at is null and ${readableBy({ principal }, "contact")}
    order by l.created_at, lower(concat_ws(' ', r.first_name, r.last_name, r.email)), r.id`);
  return result.rows.map((row) => ({
    id: row.id,
    label: contactName({ firstName: row.first_name, lastName: row.last_name }) || row.email || "",
    email: row.email,
  }));
}

async function organizationsOf(db: DbOrTx, principal: Principal, meetingId: string): Promise<Ref[]> {
  const result = await db.execute<{ id: string; name: string }>(sql`
    select r.id, r.name
    from meeting_organizations l join organizations r on r.id = l.organization_id
    where l.meeting_id = ${meetingId}::uuid and r.deleted_at is null and ${readableBy({ principal }, "organization")}
    order by l.created_at, lower(r.name), r.id`);
  return result.rows.map((row) => ({ id: row.id, label: row.name }));
}

async function dealOf(db: DbOrTx, principal: Principal, dealId: string | null): Promise<Ref | null> {
  if (!dealId) return null;
  const result = await db.execute<{ id: string; title: string }>(sql`
    select r.id, r.title from deals r
    where r.id = ${dealId}::uuid and r.deleted_at is null and ${readableBy({ principal }, "deal")}`);
  const row = result.rows[0];
  return row ? { id: row.id, label: row.title } : null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** The API representation of a meeting for a principal holding `access`. */
export async function presentMeeting(
  db: DbOrTx,
  principal: Principal,
  row: MeetingRow,
  access: AccessLevel,
): Promise<Meeting> {
  return {
    id: row.id,
    version: row.version,
    access,
    owner: await principalRef(db, "user", row.ownerId),
    team: await principalRef(db, "team", row.teamId),
    tags: [],
    customFields: {},
    createdBy: actor(row.createdByKind, row.createdById, row.createdByLabel),
    updatedBy: actor(row.updatedByKind, row.updatedById, row.updatedByLabel),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    title: row.title,
    description: row.description,
    status: row.status,
    startAt: iso(row.startAt),
    endAt: iso(row.endAt),
    location: row.location,
    meetingUrl: row.meetingUrl,
    notes: row.notes,
    deal: await dealOf(db, principal, row.dealId),
    participants: await participantsOf(db, principal, row.id),
    organizations: await organizationsOf(db, principal, row.id),
    deletedAt: iso(row.deletedAt),
  };
}

/** The representation webhooks carry: everything, as the system sees it. */
export async function eventRepresentation(db: DbOrTx, row: MeetingRow): Promise<Meeting> {
  return presentMeeting(db, systemPrincipal(), row, "manage");
}

export async function loadMeetingRow(
  db: DbOrTx,
  id: string,
  options: { includeDeleted?: boolean; forUpdate?: boolean } = {},
): Promise<MeetingRow> {
  const query = db
    .select()
    .from(meetings)
    .where(and(eq(meetings.id, id), options.includeDeleted ? undefined : isNull(meetings.deletedAt)));
  const [row] = options.forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row;
}

/** The access level on a meeting, deleted ones included (for restore and administrators). */
async function levelOnAnyMeeting(db: DbOrTx, principal: Principal, row: MeetingRow) {
  return levelFor(principal, {
    ownerId: row.ownerId,
    teamId: row.teamId,
    grants: await loadGrants(db, "meeting", row.id),
  });
}

/** `GET /meetings/{id}`. Administrators can also read deleted meetings. */
export async function getMeeting(ctx: ServiceContext, id: string): Promise<Meeting> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadMeetingRow(ctx.db, id, { includeDeleted: ctx.principal.role === "admin" });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "meeting", id, "read");
  return presentMeeting(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

export function requireWriter(ctx: ServiceContext) {
  requireScope(ctx, WRITE_SCOPE);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
}

const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

/** Rich text as stored: sanitized, and null when nothing visible is left. */
function cleanRichText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const html = sanitizeRichText(value);
  const visible = html
    .replace(/<(?!img\b)[^>]*>/gi, "")
    .replace(/&nbsp;/g, " ")
    .trim();
  return visible || /<img\b/i.test(html) ? html : null;
}

function cleanUrl(value: string | null | undefined): string | null | undefined {
  const text = cleanText(value);
  if (!text) return text;
  let valid = /^https?:\/\/\S+$/i.test(text);
  if (valid) {
    try {
      new URL(text);
    } catch {
      valid = false;
    }
  }
  if (!valid) throw fieldError("meetingUrl", "Enter a link that starts with https:// or http://");
  return text;
}

function checkTimes(startAt: Date | null | undefined, endAt: Date | null | undefined) {
  if (startAt && endAt && endAt.getTime() < startAt.getTime()) {
    throw fieldError("endAt", "The end is before the start");
  }
}

/** Core values present in the input, normalized. Keys match the field catalog. */
function coreValues(input: MeetingCreate | MeetingPatch): MeetingValues {
  const values: MeetingValues = {};
  if (input.title !== undefined) values.title = input.title.trim();
  if (input.status !== undefined) values.status = input.status;
  if (input.startAt !== undefined) values.startAt = new Date(input.startAt);
  if (input.endAt !== undefined) values.endAt = input.endAt === null ? null : new Date(input.endAt);
  const location = cleanText(input.location);
  if (location !== undefined) values.location = location;
  const meetingUrl = cleanUrl(input.meetingUrl);
  if (meetingUrl !== undefined) values.meetingUrl = meetingUrl;
  const description = cleanRichText(input.description);
  if (description !== undefined) values.description = description;
  const notes = cleanRichText(input.notes);
  if (notes !== undefined) values.notes = notes;
  if (input.dealId !== undefined) values.dealId = input.dealId;
  if (input.ownerId !== undefined) values.ownerId = input.ownerId;
  if (input.teamId !== undefined) values.teamId = input.teamId;
  return values;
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

/** Ids among `ids` the principal can read, read in the caller's transaction. */
async function readableIds(
  ctx: ServiceContext,
  db: DbOrTx,
  type: ShareableType,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const table = SHAREABLE_TABLES[type];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(sql`${table.id} = any(${`{${ids.join(",")}}`}::uuid[])`, visibleWhere(ctx, type, "read")));
  return new Set(rows.map((row) => row.id));
}

const LINK_ERRORS = {
  contact: { field: "contactIds", message: "Choose contacts you can see" },
  organization: { field: "organizationIds", message: "Choose organizations you can see" },
  deal: { field: "dealId", message: "Choose a deal you can see" },
} as const;

/** 422 unless the principal can read every record. */
async function assertReadable(
  ctx: ServiceContext,
  db: DbOrTx,
  type: keyof typeof LINK_ERRORS,
  ids: string[],
) {
  const readable = await readableIds(ctx, db, type, ids);
  if (ids.some((id) => !readable.has(id))) {
    const { field, message } = LINK_ERRORS[type];
    throw fieldError(field, message);
  }
}

const unique = (ids: string[]) => [...new Set(ids)];

const isEmptyValue = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Audit and webhook snapshot of the stored fields. */
function snapshot(row: MeetingRow): Record<string, unknown> {
  const { searchText: _searchText, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => !isEmptyValue(value)));
}

function staleVersion() {
  return conflict("This meeting was changed by someone else. Reload it and try again.");
}

const STATUS_TITLES = {
  planned: "Meeting planned again",
  completed: "Meeting completed",
  cancelled: "Meeting cancelled",
} as const;

// ── Create ───────────────────────────────────────────────────────────────

/** `POST /meetings`. */
export async function createMeeting(ctx: ServiceContext, input: MeetingCreate): Promise<Meeting> {
  requireWriter(ctx);
  const values = coreValues(input);
  checkTimes(values.startAt, values.endAt);
  if (values.ownerId === undefined && ctx.principal.kind === "user") values.ownerId = ctx.principal.id;
  const contactIds = unique(input.contactIds ?? []);
  const organizationIds = unique(input.organizationIds ?? []);
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    const written = [
      ...Object.keys(values).filter(
        (key) =>
          !isEmptyValue(values[key as keyof MeetingValues]) &&
          !(key === "ownerId" && input.ownerId === undefined),
      ),
      ...(contactIds.length ? ["participants"] : []),
      ...(organizationIds.length ? ["organizations"] : []),
    ];
    await assertFieldsWritable(tx, ctx.principal, "meeting", written);
    await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    await assertReadable(ctx, tx, "contact", contactIds);
    await assertReadable(ctx, tx, "organization", organizationIds);
    if (values.dealId) await assertReadable(ctx, tx, "deal", [values.dealId]);
    const [created] = await tx
      .insert(meetings)
      .values({ ...values, title: input.title.trim(), ...createdByColumns(actorNow) })
      .returning();
    const meeting = created!;
    if (contactIds.length > 0) {
      await tx
        .insert(meetingParticipants)
        .values(contactIds.map((contactId) => ({ meetingId: meeting.id, contactId })));
    }
    if (organizationIds.length > 0) {
      await tx
        .insert(meetingOrganizations)
        .values(organizationIds.map((organizationId) => ({ meetingId: meeting.id, organizationId })));
    }
    await refreshSearchText(tx, "meeting", [meeting.id]);
    await grantCreatorAccess(tx, ctx, "meeting", meeting.id);
    await addActivity(tx, {
      entityType: "meeting",
      entityId: meeting.id,
      type: "system",
      title: "Meeting created",
      actor: actorNow,
    });
    await syncMeetingActivities(tx, meeting, actorNow);
    await audit(tx, ctx, {
      action: "create",
      entityType: "meeting",
      entityId: meeting.id,
      changes: {
        ...snapshot(meeting),
        ...(contactIds.length ? { participantIds: contactIds } : {}),
        ...(organizationIds.length ? { organizationIds } : {}),
      },
    });
    await notifyOwnerChange(tx, ctx, {
      entityType: "meeting",
      entityId: meeting.id,
      title: meeting.title,
      previousOwnerId: null,
      newOwnerId: meeting.ownerId,
    });
    await emitEvent(tx, "meeting.created", await eventRepresentation(tx, meeting));
    return meeting;
  });
  const level = await levelOnAnyMeeting(ctx.db, ctx.principal, row);
  return presentMeeting(ctx.db, ctx.principal, row, level ?? "read");
}

// ── Update ───────────────────────────────────────────────────────────────

/** `PATCH /meetings/{id}`: changes the fields present in the patch. */
export async function updateMeeting(ctx: ServiceContext, id: string, patch: MeetingPatch): Promise<Meeting> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const values = coreValues(patch);
  const row = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "meeting", id, "write", tx);
    const current = await loadMeetingRow(tx, id, { forUpdate: true });
    if (patch.version !== undefined && patch.version !== current.version) throw staleVersion();
    const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (Object.keys(changes).length === 0) return current;
    if ((changes.ownerId || changes.teamId) && !levelAtLeast(level, "manage")) {
      throw forbidden("Only people who manage this meeting can change its owner or team");
    }
    await assertFieldsWritable(tx, ctx.principal, "meeting", Object.keys(changes));
    checkTimes(
      values.startAt !== undefined ? values.startAt : current.startAt,
      values.endAt !== undefined ? values.endAt : current.endAt,
    );
    if (changes.ownerId || changes.teamId) await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    if (changes.dealId && values.dealId) await assertReadable(ctx, tx, "deal", [values.dealId]);
    const [updated] = await tx
      .update(meetings)
      .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
      .where(eq(meetings.id, id))
      .returning();
    const meeting = updated!;
    await refreshSearchText(tx, "meeting", [id]);
    await syncMeetingActivities(tx, meeting, actorNow);
    if (changes.status) {
      await addActivity(tx, {
        entityType: "meeting",
        entityId: id,
        type: "system",
        title: STATUS_TITLES[meeting.status],
        actor: actorNow,
      });
    }
    await audit(tx, ctx, { action: "update", entityType: "meeting", entityId: id, changes });
    await notifyOwnerChange(tx, ctx, {
      entityType: "meeting",
      entityId: id,
      title: meeting.title,
      previousOwnerId: current.ownerId,
      newOwnerId: meeting.ownerId,
    });
    await emitEvent(tx, "meeting.updated", await eventRepresentation(tx, meeting));
    return meeting;
  });
  // A new owner or team can change what the principal holds.
  const after = await levelOnAnyMeeting(ctx.db, ctx.principal, row);
  return presentMeeting(ctx.db, ctx.principal, row, after ?? "read");
}

// ── Delete and restore ───────────────────────────────────────────────────

async function deleteWithEvent(tx: DbOrTx, ctx: ServiceContext, id: string) {
  const actorNow = actorOf(ctx.principal);
  const [row] = await tx
    .update(meetings)
    .set({ deletedAt: new Date(), version: sql`${meetings.version} + 1`, ...updatedByColumns(actorNow) })
    .where(and(eq(meetings.id, id), isNull(meetings.deletedAt)))
    .returning();
  if (!row) throw notFound();
  await syncMeetingActivities(tx, row, actorNow);
  await audit(tx, ctx, { action: "delete", entityType: "meeting", entityId: id });
  await emitEvent(tx, "meeting.deleted", await eventRepresentation(tx, row));
}

/** `DELETE /meetings/{id}`: soft delete (manage access); its timeline entries on linked records go too. */
export async function deleteMeeting(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "meeting", id, "manage", tx);
    await deleteWithEvent(tx, ctx, id);
  });
}

/** `POST /meetings/{id}/restore`: brings a deleted meeting back (manage access on the deleted record). */
export async function restoreMeeting(ctx: ServiceContext, id: string): Promise<Meeting> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    const current = await loadMeetingRow(tx, id, { includeDeleted: true, forUpdate: true });
    const level = await levelOnAnyMeeting(tx, ctx.principal, current);
    if (!level) throw notFound();
    if (!levelAtLeast(level, "manage")) throw forbidden();
    if (!current.deletedAt) return current;
    const [restored] = await tx
      .update(meetings)
      .set({ deletedAt: null, version: current.version + 1, ...updatedByColumns(actorNow) })
      .where(eq(meetings.id, id))
      .returning();
    await refreshSearchText(tx, "meeting", [id]);
    await syncMeetingActivities(tx, restored!, actorNow);
    await audit(tx, ctx, { action: "restore", entityType: "meeting", entityId: id });
    await emitEvent(tx, "meeting.updated", await eventRepresentation(tx, restored!));
    return restored!;
  });
  return presentMeeting(ctx.db, ctx.principal, row, "manage");
}

// ── Bulk ─────────────────────────────────────────────────────────────────

/**
 * `POST /meetings/bulk`: owner, team and delete need manage access;
 * meetings without it are skipped. Meetings have no tags.
 */
export async function bulkMeetings(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
  requireWriter(ctx);
  const action = input.action;
  if (action.type === "add_tags" || action.type === "remove_tags") {
    throw fieldError("action", "Meetings have no tags");
  }
  const ids = unique(input.ids);
  const fieldKey = action.type === "set_owner" ? "ownerId" : action.type === "set_team" ? "teamId" : null;
  if (fieldKey) await assertFieldsWritable(ctx.db, ctx.principal, "meeting", [fieldKey]);
  const allowed = await filterAccessible(ctx, "meeting", ids, "manage");
  const actorNow = actorOf(ctx.principal);
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    if (action.type === "set_owner") await assertOwnerAndTeam(tx, action.ownerId, undefined);
    if (action.type === "set_team") await assertOwnerAndTeam(tx, undefined, action.teamId);
    for (const id of ids) {
      if (!allowed.has(id)) continue;
      updated++;
      if (action.type === "delete") {
        await deleteWithEvent(tx, ctx, id);
        continue;
      }
      const current = await loadMeetingRow(tx, id, { forUpdate: true });
      const values: MeetingValues =
        action.type === "set_owner" ? { ownerId: action.ownerId } : { teamId: action.teamId };
      const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
      if (Object.keys(changes).length === 0) continue;
      const [row] = await tx
        .update(meetings)
        .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
        .where(eq(meetings.id, id))
        .returning();
      await audit(tx, ctx, {
        action: "update",
        entityType: "meeting",
        entityId: id,
        changes: { ...changes, bulk: true },
      });
      await notifyOwnerChange(tx, ctx, {
        entityType: "meeting",
        entityId: id,
        title: row!.title,
        previousOwnerId: current.ownerId,
        newOwnerId: row!.ownerId,
      });
      await emitEvent(tx, "meeting.updated", await eventRepresentation(tx, row!));
    }
  });
  return { updated, skipped: ids.filter((id) => !allowed.has(id)) };
}

// ── Participants and organizations ───────────────────────────────────────

type LinkKind = "participants" | "organizations";

const LINKS = {
  participants: { type: "contact", auditKey: "participantIds", max: MAX_MEETING_PARTICIPANTS },
  organizations: { type: "organization", auditKey: "organizationIds", max: MAX_MEETING_ORGANIZATIONS },
} as const;

/** Ids of the linked contacts or organizations, oldest link first. */
async function linkedIds(db: DbOrTx, meetingId: string, kind: LinkKind): Promise<string[]> {
  if (kind === "participants") {
    const rows = await db
      .select({ id: meetingParticipants.contactId })
      .from(meetingParticipants)
      .where(eq(meetingParticipants.meetingId, meetingId))
      .orderBy(meetingParticipants.createdAt, meetingParticipants.contactId);
    return rows.map((row) => row.id);
  }
  const rows = await db
    .select({ id: meetingOrganizations.organizationId })
    .from(meetingOrganizations)
    .where(eq(meetingOrganizations.meetingId, meetingId))
    .orderBy(meetingOrganizations.createdAt, meetingOrganizations.organizationId);
  return rows.map((row) => row.id);
}

async function writeLinks(
  db: DbOrTx,
  meetingId: string,
  kind: LinkKind,
  added: string[],
  removed: string[],
): Promise<void> {
  const removedIds = sql`${`{${removed.join(",")}}`}::uuid[]`;
  if (kind === "participants") {
    if (removed.length > 0) {
      await db
        .delete(meetingParticipants)
        .where(
          and(
            eq(meetingParticipants.meetingId, meetingId),
            sql`${meetingParticipants.contactId} = any(${removedIds})`,
          ),
        );
    }
    if (added.length > 0) {
      await db.insert(meetingParticipants).values(added.map((contactId) => ({ meetingId, contactId })));
    }
    return;
  }
  if (removed.length > 0) {
    await db
      .delete(meetingOrganizations)
      .where(
        and(
          eq(meetingOrganizations.meetingId, meetingId),
          sql`${meetingOrganizations.organizationId} = any(${removedIds})`,
        ),
      );
  }
  if (added.length > 0) {
    await db
      .insert(meetingOrganizations)
      .values(added.map((organizationId) => ({ meetingId, organizationId })));
  }
}

/**
 * Replaces the linked contacts or organizations the principal can see with
 * `wanted` (read access to each). Linked records the principal cannot see
 * stay linked. Bumps the version only when something changed.
 */
async function replaceLinks(
  ctx: ServiceContext,
  meetingId: string,
  kind: LinkKind,
  wantedIds: string[],
  version: number | undefined,
): Promise<Meeting> {
  requireWriter(ctx);
  const link = LINKS[kind];
  const wanted = unique(wantedIds);
  const actorNow = actorOf(ctx.principal);
  const { row, level } = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "meeting", meetingId, "write", tx);
    const current = await loadMeetingRow(tx, meetingId, { forUpdate: true });
    if (version !== undefined && version !== current.version) throw staleVersion();
    await assertReadable(ctx, tx, link.type, wanted);
    const existing = await linkedIds(tx, meetingId, kind);
    const visible = await readableIds(ctx, tx, link.type, existing);
    const added = wanted.filter((id) => !existing.includes(id));
    const removed = existing.filter((id) => visible.has(id) && !wanted.includes(id));
    if (added.length === 0 && removed.length === 0) return { row: current, level };
    await assertFieldsWritable(tx, ctx.principal, "meeting", [kind]);
    const final = [...existing.filter((id) => !removed.includes(id)), ...added];
    if (final.length > link.max) {
      throw fieldError(LINK_ERRORS[link.type].field, `A meeting can have at most ${link.max} ${kind}`);
    }
    await writeLinks(tx, meetingId, kind, added, removed);
    const [touched] = await tx
      .update(meetings)
      .set({ version: current.version + 1, ...updatedByColumns(actorNow) })
      .where(eq(meetings.id, meetingId))
      .returning();
    await syncMeetingActivities(tx, touched!, actorNow);
    await audit(tx, ctx, {
      action: "update",
      entityType: "meeting",
      entityId: meetingId,
      changes: { [link.auditKey]: [existing, final] },
    });
    await emitEvent(tx, "meeting.updated", await eventRepresentation(tx, touched!));
    return { row: touched!, level };
  });
  return presentMeeting(ctx.db, ctx.principal, row, level);
}

/** `PUT /meetings/{id}/participants`. */
export function setParticipants(
  ctx: ServiceContext,
  meetingId: string,
  input: MeetingParticipantsInput,
): Promise<Meeting> {
  return replaceLinks(ctx, meetingId, "participants", input.contactIds, input.version);
}

/** `PUT /meetings/{id}/organizations`. */
export function setOrganizations(
  ctx: ServiceContext,
  meetingId: string,
  input: MeetingOrganizationsInput,
): Promise<Meeting> {
  return replaceLinks(ctx, meetingId, "organizations", input.organizationIds, input.version);
}
