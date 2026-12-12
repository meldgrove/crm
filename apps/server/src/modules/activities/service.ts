import { and, desc, eq, getTableColumns, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  isManualActivityType,
  parseActivityTypes,
  TIMELINE_PAGE_SIZE,
  type Activity,
  type ActivityInput,
  type ActivityPatch,
  type Timeline,
  type TimelineQuery,
} from "@crm/shared/api/activities";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import { isShareableType } from "@crm/shared/entities";
import { contactName } from "@crm/shared/format";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import { activities, contactOrganizations, contacts } from "../../db/schema";
import { actorOf, type Principal } from "../../auth/principal";
import { readableContact } from "../../access/contacts";
import { filterAccessible, requireAccess } from "../../access/records";
import { addActivity, relatedActivityVisible } from "../../core/activities";
import { audit, diff } from "../../core/audit";
import { emitEvent } from "../../core/events";
import { requireScope, type ServiceContext } from "../../core/context";
import { fieldError, forbidden, notFound, validationError } from "../../http/errors";
import { attendanceRows } from "../attendance/timeline";

type ActivityRow = typeof activities.$inferSelect;

// ── Cursor ────────────────────────────────────────────────────────────────

/** Keyset position: occurred_at with PostgreSQL's microseconds (never via a JS Date) and the id. */
type Position = { at: string; id: string };

const POSITION_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(position: Position): string {
  return Buffer.from(`${position.at}|${position.id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): Position {
  const [at = "", id = ""] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (!POSITION_AT.test(at) || !UUID.test(id)) throw fieldError("cursor", "Invalid cursor");
  return { at, id };
}

// ── Mapping ───────────────────────────────────────────────────────────────

function actorFromRow(row: ActivityRow): Actor {
  const kind = (ACTOR_KINDS as readonly string[]).includes(row.actorKind)
    ? (row.actorKind as ActorKind)
    : "unknown";
  return { kind, id: row.actorId, label: row.actorLabel };
}

function isAuthor(principal: Principal, row: ActivityRow): boolean {
  return principal.kind !== "system" && row.actorKind === principal.kind && row.actorId === principal.id;
}

/**
 * Manual entries can be changed by their author with write access to the
 * record, and by everyone who manages the record. API keys also need the
 * `activities:write` scope.
 */
function mayEdit(principal: Principal, row: ActivityRow, level: AccessLevel | null): boolean {
  if (!isManualActivityType(row.type)) return false;
  if (principal.kind === "api_key" && !principal.scopes.includes("activities:write")) return false;
  return levelAtLeast(level, "manage") || (isAuthor(principal, row) && levelAtLeast(level, "write"));
}

function toActivity(row: ActivityRow, canEdit: boolean, entityLabel: string | null = null): Activity {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    type: row.type,
    title: row.title,
    body: row.body,
    occurredAt: row.occurredAt.toISOString(),
    metadata: row.metadata ?? {},
    related: row.relatedType && row.relatedId ? { type: row.relatedType, id: row.relatedId } : null,
    actor: actorFromRow(row),
    canEdit,
    entityLabel,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The webhook representation: the API shape without per-principal fields. */
function eventData(activity: Activity): Record<string, unknown> {
  const { canEdit: _canEdit, entityLabel: _entityLabel, ...data } = activity;
  return data;
}

// ── Timeline ──────────────────────────────────────────────────────────────

/**
 * One page of a record's timeline, newest first. Needs read access to the
 * record. Organizations with `include=contacts` also list the entries of
 * linked contacts the principal can read, labelled with the contact's name.
 */
export async function listTimeline(ctx: ServiceContext, query: TimelineQuery): Promise<Timeline> {
  requireScope(ctx, "activities:read");
  const level = await requireAccess(ctx, query.entityType, query.entityId, "read");
  const position = query.cursor ? decodeCursor(query.cursor) : null;
  const types = parseActivityTypes(query.types);
  const aggregate = query.include === "contacts" && query.entityType === "organization";

  let scope: SQL = and(eq(activities.entityType, query.entityType), eq(activities.entityId, query.entityId))!;
  if (aggregate) {
    const linked = ctx.db
      .select({ id: contactOrganizations.contactId })
      .from(contactOrganizations)
      .innerJoin(contacts, eq(contacts.id, contactOrganizations.contactId))
      .where(and(eq(contactOrganizations.organizationId, query.entityId), readableContact(ctx.principal)));
    scope = or(scope, and(eq(activities.entityType, "contact"), inArray(activities.entityId, linked)))!;
  }

  const rows = await ctx.db
    .select({
      ...getTableColumns(activities),
      position: sql<string>`to_char(${activities.occurredAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(activities)
    .where(
      and(
        isNull(activities.deletedAt),
        scope,
        types.length > 0 ? inArray(activities.type, types) : undefined,
        relatedActivityVisible(ctx),
        position
          ? sql`(${activities.occurredAt}, ${activities.id}) < (${position.at}::timestamptz, ${position.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(activities.occurredAt), desc(activities.id))
    .limit(TIMELINE_PAGE_SIZE + 1);

  if (query.entityType === "contact" && (types.length === 0 || types.includes("attendance"))) {
    const imported = await attendanceRows(ctx, query.entityId, position);
    if (imported.length) {
      rows.push(...imported);
      rows.sort((a, b) =>
        a.position === b.position ? b.id.localeCompare(a.id) : a.position > b.position ? -1 : 1,
      );
    }
  }
  const page = rows.slice(0, TIMELINE_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > TIMELINE_PAGE_SIZE && last ? encodeCursor({ at: last.position, id: last.id }) : null;

  // Entries of linked contacts: their names, and the principal's access to edit them.
  const foreign = page.filter(
    (row) => row.entityType !== query.entityType || row.entityId !== query.entityId,
  );
  const contactIds = [...new Set(foreign.map((row) => row.entityId))];
  const labels = new Map<string, string>();
  const levels = new Map<string, AccessLevel>();
  if (contactIds.length > 0) {
    const named = await ctx.db
      .select({
        id: contacts.id,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
      })
      .from(contacts)
      .where(inArray(contacts.id, contactIds));
    for (const contact of named) labels.set(contact.id, contactName(contact) || contact.email || "");
    const manualIds = [
      ...new Set(foreign.filter((row) => isManualActivityType(row.type)).map((row) => row.entityId)),
    ];
    if (manualIds.length > 0) {
      for (const id of manualIds) levels.set(id, "read");
      for (const id of await filterAccessible(ctx, "contact", manualIds, "write")) levels.set(id, "write");
      for (const id of await filterAccessible(ctx, "contact", manualIds, "manage")) levels.set(id, "manage");
    }
  }

  return {
    items: page.map(({ position: _position, ...row }) => {
      const own = row.entityType === query.entityType && row.entityId === query.entityId;
      return own
        ? {
            ...toActivity(row, mayEdit(ctx.principal, row, level)),
            ...(row.type === "meeting" &&
            row.entityType === "contact" &&
            ["manual", "hub", "calendar"].includes(String(row.metadata?.source)) &&
            ctx.principal.kind === "user" &&
            ctx.principal.role !== "viewer" &&
            (levelAtLeast(level, "manage") || (isAuthor(ctx.principal, row) && levelAtLeast(level, "write")))
              ? { canRetract: true }
              : {}),
          }
        : toActivity(
            row,
            mayEdit(ctx.principal, row, levels.get(row.entityId) ?? null),
            labels.get(row.entityId) ?? null,
          );
    }),
    nextCursor,
  };
}

// ── Manual entries ────────────────────────────────────────────────────────

function cleanText(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

function requireContent(title: string | null, body: string | null) {
  if (!title && !body) {
    throw validationError(
      { title: ["Add a title or a text"], body: ["Add a title or a text"] },
      "Add a title or a text",
    );
  }
}

/** Adds a note or call to a record (write access). Emits `activity.created`. */
export async function createActivity(ctx: ServiceContext, input: ActivityInput): Promise<Activity> {
  requireScope(ctx, "activities:write");
  const title = cleanText(input.title);
  const body = cleanText(input.body);
  requireContent(title, body);
  return ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, input.entityType, input.entityId, "write", tx, true);
    const id = await addActivity(tx, {
      entityType: input.entityType,
      entityId: input.entityId,
      type: input.type,
      title,
      body,
      occurredAt: input.occurredAt ? new Date(input.occurredAt) : undefined,
      actor: actorOf(ctx.principal),
    });
    const [row] = await tx.select().from(activities).where(eq(activities.id, id));
    const activity = toActivity(row!, true);
    await audit(tx, ctx, {
      action: "create",
      entityType: "activity",
      entityId: id,
      changes: {
        entityType: input.entityType,
        entityId: input.entityId,
        type: input.type,
        title,
        body,
        occurredAt: activity.occurredAt,
      },
    });
    await emitEvent(tx, "activity.created", eventData(activity));
    return activity;
  });
}

/** Loads a manual entry the principal may change, or throws 404/403. */
async function loadEditable(ctx: ServiceContext, tx: DbOrTx, id: string) {
  const [row] = await tx
    .select()
    .from(activities)
    .where(and(eq(activities.id, id), isNull(activities.deletedAt)))
    .for("update");
  if (!row || !isShareableType(row.entityType)) throw notFound();
  // Entries of records the principal cannot read do not exist for them.
  const level = await requireAccess(ctx, row.entityType, row.entityId, "read", tx);
  if (!isManualActivityType(row.type)) throw forbidden("Only notes and calls can be changed");
  if (!mayEdit(ctx.principal, row, level)) {
    throw forbidden("Only the author or someone who manages the record can change this entry");
  }
  return row;
}

/** Changes a note or call: its author (with write access) or a manager of the record. */
export async function updateActivity(
  ctx: ServiceContext,
  id: string,
  patch: ActivityPatch,
): Promise<Activity> {
  requireScope(ctx, "activities:write");
  return ctx.db.transaction(async (tx) => {
    const row = await loadEditable(ctx, tx, id);
    const next = {
      title: patch.title !== undefined ? cleanText(patch.title) : row.title,
      body: patch.body !== undefined ? cleanText(patch.body) : row.body,
      occurredAt: patch.occurredAt !== undefined ? new Date(patch.occurredAt) : row.occurredAt,
    };
    requireContent(next.title, next.body);
    const changes = diff({ title: row.title, body: row.body, occurredAt: row.occurredAt }, next);
    if (Object.keys(changes).length === 0) return toActivity(row, true);
    const [updated] = await tx
      .update(activities)
      .set({ ...next, updatedAt: new Date() })
      .where(eq(activities.id, id))
      .returning();
    await audit(tx, ctx, { action: "update", entityType: "activity", entityId: id, changes });
    return toActivity(updated!, true);
  });
}

/** Deletes a note or call (soft): its author (with write access) or a manager of the record. */
export async function deleteActivity(ctx: ServiceContext, id: string): Promise<{ ok: true }> {
  requireScope(ctx, "activities:write");
  await ctx.db.transaction(async (tx) => {
    const row = await loadEditable(ctx, tx, id);
    const now = new Date();
    await tx.update(activities).set({ deletedAt: now, updatedAt: now }).where(eq(activities.id, id));
    await audit(tx, ctx, {
      action: "delete",
      entityType: "activity",
      entityId: id,
      changes: {
        entityType: row.entityType,
        entityId: row.entityId,
        type: row.type,
        title: row.title,
        occurredAt: row.occurredAt.toISOString(),
      },
    });
  });
  return { ok: true };
}
