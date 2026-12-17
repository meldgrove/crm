import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import type { Actor } from "@crm/shared/attribution";
import type { RecordType } from "@crm/shared/entities";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { WebhookTopic } from "@crm/shared/webhooks";
import type { DbOrTx } from "../db/client";
import { teams, users } from "../db/schema";
import { actorOf, updatedByColumns, type Principal } from "../auth/principal";
import { assertFieldsWritable } from "../access/fields";
import { filterAccessible, loadGrants, requireAccess } from "../access/records";
import { levelFor, roleAllows } from "../access/rule";
import { requireScope, type ServiceContext } from "../core/context";
import { audit, diff } from "../core/audit";
import { emitEvent } from "../core/events";
import { notifyOwnerChange } from "../core/notify";
import { changesSearchText, refreshSearchText } from "../core/search-text";
import { fieldError, forbidden, notFound, validationError } from "../http/errors";
import type { RecordTypeDefinition } from "./definition";
import { TYPE_SCOPES } from "./scopes";
import { ensureTags } from "./tags";

/**
 * The lifecycle of core records: changing a record (`changeRecord`), and
 * delete, restore and bulk actions for every record type, each in one
 * transaction with its access check.
 *
 * A record module describes its type with a `RecordWriter` and passes it in;
 * the writer's hooks handle type-specific rules such as a contact's email addresses.
 */

/** The columns the lifecycle reads on every record row. */
export type LifecycleRow = {
  id: string;
  ownerId: string | null;
  teamId: string | null;
  version: number;
  deletedAt: Date | null;
};

export type RecordWriter<Row extends LifecycleRow> = {
  definition: RecordTypeDefinition;
  /** The row, locked for the rest of the transaction; 404 when missing or deleted (unless `includeDeleted`). */
  lock: (db: DbOrTx, id: string, options?: { includeDeleted?: boolean }) => Promise<Row>;
  /** The record as webhooks carry it. */
  representation: (db: DbOrTx, row: Row) => Promise<Record<string, unknown>>;
  /** The record's name or title, for owner notifications. */
  title: (row: Row) => string;
  /** After the row is marked deleted, before its audit entry. */
  afterDelete?: (tx: DbOrTx, row: Row, actor: Actor) => Promise<void>;
  /** Before a deleted row comes back: checks, more columns to set, and changes for the audit entry. */
  beforeRestore?: (
    tx: DbOrTx,
    row: Row,
  ) => Promise<{ values?: Record<string, unknown>; changes?: Record<string, unknown> } | void>;
  /** After the restored row and its search text are written, before its audit entry. */
  afterRestore?: (tx: DbOrTx, row: Row, actor: Actor) => Promise<void>;
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Changes the row with the columns in `values` and returns it. */
async function writeRow<Row extends LifecycleRow>(
  tx: DbOrTx,
  writer: RecordWriter<Row>,
  values: Record<string, unknown>,
  where: SQL | undefined,
): Promise<Row | undefined> {
  const { table } = writer.definition;
  const rows = await tx
    .update(table)
    .set(values as PgUpdateSetSource<typeof table>)
    .where(where)
    .returning();
  return rows[0] as Row | undefined;
}

// ── Change ───────────────────────────────────────────────────────────────

export type RecordChange = {
  /** The columns that change. None for a change around the record, such as its links. */
  values?: Record<string, unknown>;
  /** What the record's history shows: `{ field: [before, after] }`. */
  changes: Record<string, unknown>;
  /** Default: an `update` with the event `<type>.updated`. */
  as?: { action: string; topic: WebhookTopic; data?: Record<string, unknown> };
};

/**
 * Every change to an existing record goes through here, also one that only
 * concerns its links. It writes the columns and everything that belongs to a
 * change: the version, who changed it, the search text, the history entry, the
 * new owner's notification and the webhook event. The caller has checked
 * access and holds the lock on the row (`current`, as it was before). A
 * deleted record can change too, when a merge moves its links: no event then.
 */
export async function changeRecord<Row extends LifecycleRow>(
  tx: DbOrTx,
  ctx: ServiceContext,
  writer: RecordWriter<Row>,
  current: Pick<LifecycleRow, "id" | "ownerId" | "deletedAt">,
  { values = {}, changes, as }: RecordChange,
): Promise<Row> {
  const { type, table } = writer.definition;
  const row = (await writeRow(
    tx,
    writer,
    { ...values, version: sql`${table.version} + 1`, ...updatedByColumns(actorOf(ctx.principal)) },
    eq(table.id, current.id),
  ))!;
  if (changesSearchText(type, Object.keys(values))) await refreshSearchText(tx, type, [row.id]);
  await audit(tx, ctx, {
    action: as?.action ?? "update",
    entityType: type,
    entityId: row.id,
    changes,
  });
  if (current.deletedAt) return row;
  await notifyOwnerChange(tx, ctx, {
    entityType: type,
    entityId: row.id,
    title: writer.title(row),
    previousOwnerId: current.ownerId,
    newOwnerId: row.ownerId,
  });
  await emitEvent(tx, as?.topic ?? `${type}.updated`, {
    ...(await writer.representation(tx, row)),
    ...as?.data,
  });
  return row;
}

// ── Shared checks ────────────────────────────────────────────────────────

/** API keys need the type's write scope; viewers can't change records. */
export function requireRecordWriter(ctx: ServiceContext, type: RecordType) {
  requireScope(ctx, TYPE_SCOPES[type].write);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
}

/** The access level on a record, deleted ones included (for restore and administrators). */
export async function levelOnRecord(
  db: DbOrTx,
  principal: Principal,
  type: RecordType,
  row: Pick<LifecycleRow, "id" | "ownerId" | "teamId">,
): Promise<AccessLevel | null> {
  return levelFor(principal, {
    ownerId: row.ownerId,
    teamId: row.teamId,
    grants: await loadGrants(db, type, row.id),
  });
}

/**
 * `requireAccess` for a row that may be deleted: links to deleted records are
 * kept for a restore, and a merge moves them too.
 */
export async function requireAccessOnRow(
  ctx: ServiceContext,
  db: DbOrTx,
  type: RecordType,
  row: Pick<LifecycleRow, "id" | "ownerId" | "teamId"> & { deletedAt: Date | null },
  required: AccessLevel,
): Promise<void> {
  if (!row.deletedAt) {
    await requireAccess(ctx, type, row.id, required, db);
    return;
  }
  const level = await levelOnRecord(db, ctx.principal, type, row);
  if (!level) throw notFound();
  if (!levelAtLeast(level, required)) throw forbidden();
}

/** A new owner must be an active user, a new team one that is not archived. */
export async function assertOwnerAndTeam(
  db: DbOrTx,
  ownerId: string | null | undefined,
  teamId: string | null | undefined,
) {
  const fields = await ownerAndTeamProblems(db, ownerId, teamId);
  if (Object.keys(fields).length > 0) throw validationError(fields);
}

/** What `assertOwnerAndTeam` would refuse, keyed `ownerId` and `teamId`. */
export async function ownerAndTeamProblems(
  db: DbOrTx,
  ownerId: string | null | undefined,
  teamId: string | null | undefined,
): Promise<Record<string, string[]>> {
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
  return fields;
}

// ── Delete ───────────────────────────────────────────────────────────────

/**
 * Marks an active record deleted and writes its audit entry (`changes`, e.g.
 * what it was merged into); 404 when it is not active. Sends no webhook:
 * callers send `<type>.deleted` or their own event. Returns the deleted row.
 */
export async function markDeleted<Row extends LifecycleRow>(
  tx: DbOrTx,
  ctx: ServiceContext,
  writer: RecordWriter<Row>,
  id: string,
  changes?: Record<string, unknown>,
): Promise<Row> {
  const { table } = writer.definition;
  const actor = actorOf(ctx.principal);
  const row = await writeRow(
    tx,
    writer,
    { deletedAt: new Date(), version: sql`${table.version} + 1`, ...updatedByColumns(actor) },
    and(eq(table.id, id), isNull(table.deletedAt)),
  );
  if (!row) throw notFound();
  await writer.afterDelete?.(tx, row, actor);
  await audit(tx, ctx, { action: "delete", entityType: writer.definition.type, entityId: id, changes });
  return row;
}

async function deleteWithEvent<Row extends LifecycleRow>(
  tx: DbOrTx,
  ctx: ServiceContext,
  writer: RecordWriter<Row>,
  id: string,
) {
  const row = await markDeleted(tx, ctx, writer, id);
  await emitEvent(tx, `${writer.definition.type}.deleted`, await writer.representation(tx, row));
}

/** `DELETE /<records>/{id}`: soft delete (manage access). */
export async function deleteRecord<Row extends LifecycleRow>(
  ctx: ServiceContext,
  writer: RecordWriter<Row>,
  id: string,
): Promise<void> {
  const { type } = writer.definition;
  requireRecordWriter(ctx, type);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, type, id, "manage", tx);
    await deleteWithEvent(tx, ctx, writer, id);
  });
}

// ── Restore ──────────────────────────────────────────────────────────────

/**
 * `POST /<records>/{id}/restore`: brings a deleted record back (manage access
 * on the deleted record). Returns the row; a record that is not deleted is
 * returned unchanged.
 */
export async function restoreRecord<Row extends LifecycleRow>(
  ctx: ServiceContext,
  writer: RecordWriter<Row>,
  id: string,
): Promise<Row> {
  const { type } = writer.definition;
  requireRecordWriter(ctx, type);
  return ctx.db.transaction(async (tx) => {
    const current = await writer.lock(tx, id, { includeDeleted: true });
    const level = await levelOnRecord(tx, ctx.principal, type, current);
    if (!level) throw notFound();
    if (!levelAtLeast(level, "manage")) throw forbidden();
    if (!current.deletedAt) return current;
    const extra = (await writer.beforeRestore?.(tx, current)) ?? {};
    const actor = actorOf(ctx.principal);
    const restored = await writeRow(
      tx,
      writer,
      { deletedAt: null, ...extra.values, version: current.version + 1, ...updatedByColumns(actor) },
      eq(writer.definition.table.id, id),
    );
    await refreshSearchText(tx, type, [id]);
    await writer.afterRestore?.(tx, restored!, actor);
    await audit(tx, ctx, { action: "restore", entityType: type, entityId: id, changes: extra.changes });
    await emitEvent(tx, `${type}.updated`, await writer.representation(tx, restored!));
    return restored!;
  });
}

// ── Bulk ─────────────────────────────────────────────────────────────────

/**
 * `POST /<records>/bulk`: tags need write access, owner, team and delete need
 * manage access. Records without that access are skipped. Types without a
 * `tags` field refuse tag actions.
 */
export async function bulkRecords<Row extends LifecycleRow & { tags?: string[] }>(
  ctx: ServiceContext,
  writer: RecordWriter<Row>,
  input: BulkAction,
): Promise<BulkResult> {
  const { definition } = writer;
  const { type } = definition;
  requireRecordWriter(ctx, type);
  const action = input.action;
  const tagAction = action.type === "add_tags" || action.type === "remove_tags";
  if (tagAction && !definition.fields.some((field) => field.key === "tags")) {
    throw fieldError("action", `${capitalized(definition.noun.other)} have no tags`);
  }
  // The database returns ids in lowercase; z.uuid() also accepts uppercase.
  const ids = [...new Set(input.ids.map((id) => id.toLowerCase()))];
  const needs: AccessLevel = tagAction ? "write" : "manage";
  const fieldKey =
    action.type === "set_owner"
      ? "ownerId"
      : action.type === "set_team"
        ? "teamId"
        : action.type === "delete"
          ? null
          : "tags";
  if (fieldKey) await assertFieldsWritable(ctx.db, ctx.principal, type, [fieldKey]);
  const allowed = await filterAccessible(ctx, type, ids, needs);
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    if (action.type === "set_owner") await assertOwnerAndTeam(tx, action.ownerId, undefined);
    if (action.type === "set_team") await assertOwnerAndTeam(tx, undefined, action.teamId);
    const tagNames = action.type === "add_tags" ? await ensureTags(tx, action.tags) : [];
    // Overlapping edits lock rows in the same order. Keep skipped IDs in request order.
    for (const id of ids.toSorted()) {
      if (!allowed.has(id)) continue;
      if (action.type === "delete") {
        await deleteWithEvent(tx, ctx, writer, id);
        updated++;
        continue;
      }
      const current = await writer.lock(tx, id);
      const values: Record<string, unknown> = {};
      if (action.type === "add_tags") {
        const tags = current.tags ?? [];
        const lower = new Set(tags.map((tag) => tag.toLowerCase()));
        values.tags = [...tags, ...tagNames.filter((tag) => !lower.has(tag.toLowerCase()))];
      } else if (action.type === "remove_tags") {
        const remove = new Set(action.tags.map((tag) => tag.trim().toLowerCase()));
        values.tags = (current.tags ?? []).filter((tag) => !remove.has(tag.toLowerCase()));
      } else if (action.type === "set_owner") {
        values.ownerId = action.ownerId;
      } else {
        values.teamId = action.teamId;
      }
      const changes = diff(current as unknown as Record<string, unknown>, values);
      updated++;
      if (Object.keys(changes).length === 0) continue;
      await changeRecord(tx, ctx, writer, current, { values, changes: { ...changes, bulk: true } });
    }
  });
  return { updated, skipped: ids.filter((id) => !allowed.has(id)) };
}
