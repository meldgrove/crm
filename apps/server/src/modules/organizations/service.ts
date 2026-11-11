import { grantCreatorAccess } from "../../access/records";
import { and, eq, isNull, sql } from "drizzle-orm";
import type {
  Organization,
  OrganizationCreate,
  OrganizationPatch,
  OrganizationRef,
} from "@crm/shared/api/organizations";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import { organizations, teams, users } from "../../db/schema";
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
import { assertFieldsWritable } from "../../access/fields";
import { filterAccessible, loadGrants, requireAccess } from "../../access/records";
import { levelFor, roleAllows } from "../../access/rule";
import { AppError, conflict, forbidden, notFound, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { lockDefinitionsShared } from "../../records/locks";
import { readableBy } from "../../records/sql";
import { ensureTags } from "../../records/tags";
import { notifyOwnerChange } from "../notifications/notify";

/**
 * Organizations: create, read, change, delete and restore, and bulk
 * actions. Every write runs in one transaction with its audit entry,
 * timeline entry and webhook event. Linked contacts are in `links.ts`,
 * possible duplicates in `similar.ts`.
 *
 * Hierarchy: `parent_id` points at another organization. Changes that would
 * make an organization its own ancestor answer 409. Deleting an organization
 * keeps its children's `parent_id` and its contact links, so a restore
 * brings everything back; until then the children show the parent as
 * deleted, and lists and filters treat it as no parent.
 */

export type OrganizationRow = typeof organizations.$inferSelect;
type OrganizationValues = Partial<typeof organizations.$inferInsert>;

export const READ_SCOPE = "organizations:read" as const;
export const WRITE_SCOPE = "organizations:write" as const;

/** Core text fields people and integrations write directly. */
const TEXT_FIELDS = [
  "name",
  "legalName",
  "type",
  "industry",
  "size",
  "website",
  "phone",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "logoUrl",
  "description",
] as const;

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

/** The parent as the principal sees it: null when there is none or it is not readable. */
async function parentRef(
  db: DbOrTx,
  principal: Principal,
  parentId: string | null,
): Promise<OrganizationRef | null> {
  if (!parentId) return null;
  const result = await db.execute<{ id: string; name: string; deleted: boolean }>(sql`
    select r.id, r.name, r.deleted_at is not null as deleted
    from organizations r
    where r.id = ${parentId}::uuid and ${readableBy({ principal }, "organization")}`);
  const row = result.rows[0];
  return row ? { id: row.id, label: row.name, deleted: row.deleted } : null;
}

/** The API representation of an organization for a principal holding `access`. */
export async function presentOrganization(
  db: DbOrTx,
  principal: Principal,
  row: OrganizationRow,
  access: AccessLevel,
): Promise<Organization> {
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
    name: row.name,
    legalName: row.legalName,
    type: row.type,
    industry: row.industry,
    size: row.size,
    website: row.website,
    email: row.email,
    phone: row.phone,
    addressStreet: row.addressStreet,
    addressPostalCode: row.addressPostalCode,
    addressCity: row.addressCity,
    addressRegion: row.addressRegion,
    addressCountry: row.addressCountry,
    logoUrl: row.logoUrl,
    description: row.description,
    parent: await parentRef(db, principal, row.parentId),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

/** The representation webhooks carry: everything, as the system sees it. */
export async function eventRepresentation(db: DbOrTx, row: OrganizationRow): Promise<Organization> {
  return presentOrganization(db, systemPrincipal(), row, "manage");
}

export async function loadOrganizationRow(
  db: DbOrTx,
  id: string,
  options: { includeDeleted?: boolean; forUpdate?: boolean } = {},
): Promise<OrganizationRow> {
  const query = db
    .select()
    .from(organizations)
    .where(
      and(eq(organizations.id, id), options.includeDeleted ? undefined : isNull(organizations.deletedAt)),
    );
  const [row] = options.forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row;
}

/** The access level on an organization, deleted ones included (for restore and administrators). */
async function levelOnAny(
  db: DbOrTx,
  principal: Principal,
  row: OrganizationRow,
): Promise<AccessLevel | null> {
  return levelFor(principal, {
    ownerId: row.ownerId,
    teamId: row.teamId,
    grants: await loadGrants(db, "organization", row.id),
  });
}

/** `GET /organizations/{id}`. Administrators can also read deleted organizations. */
export async function getOrganization(ctx: ServiceContext, id: string): Promise<Organization> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadOrganizationRow(ctx.db, id, { includeDeleted: ctx.principal.role === "admin" });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "organization", id, "read");
  return presentOrganization(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

/** API keys need the write scope; viewers can't change records. */
export function requireWriter(ctx: ServiceContext) {
  requireScope(ctx, WRITE_SCOPE);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
}

export const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

/**
 * A web address as stored: `https://` is added when the scheme is missing,
 * so the value works as a link; other schemes than http and https are refused.
 */
export function webAddress(field: string, value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /\s/.test(value)) {
    throw validationError({ [field]: ["Enter a web address, e.g. https://example.org"] });
  }
  return `https://${value}`;
}

/** Core values present in the input, normalized (trimmed, email lowercase, web addresses with a scheme). */
function coreValues(input: OrganizationCreate | OrganizationPatch): OrganizationValues {
  const values: OrganizationValues = {};
  for (const key of TEXT_FIELDS) {
    const value = cleanText(input[key]);
    if (value === undefined) continue;
    if (key === "name") {
      if (value === null) throw validationError({ name: ["Enter a name"] });
      values.name = value;
    } else if ((key === "website" || key === "logoUrl") && value !== null) {
      values[key] = webAddress(key, value);
    } else {
      values[key] = value;
    }
  }
  if (input.email !== undefined)
    values.email = input.email === null ? null : input.email.trim().toLowerCase() || null;
  if (input.parentId !== undefined) values.parentId = input.parentId;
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

const CYCLE_MESSAGE = "The parent can't be this organization or one of the organizations below it";

/**
 * Checks a new parent: an active organization the principal can read that
 * is neither the organization itself nor one of its descendants (deleted
 * ones included, so a restore can't close a cycle). Hierarchy changes are
 * serialized, so two concurrent changes can't form a cycle together.
 */
async function assertParent(ctx: ServiceContext, tx: DbOrTx, id: string | null, parentId: string) {
  if (parentId === id) throw new AppError(409, "conflict", CYCLE_MESSAGE, { parentId: [CYCLE_MESSAGE] });
  try {
    await requireAccess(ctx, "organization", parentId, "read", tx);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw validationError({ parentId: ["Choose an organization you can see"] });
  }
  if (!id) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('organizations:hierarchy'))`);
  const result = await tx.execute<{ found: boolean }>(sql`
    with recursive ancestors(id) as (
      select ${parentId}::uuid
      union
      select o.parent_id from organizations o join ancestors a on o.id = a.id where o.parent_id is not null
    )
    select exists (select 1 from ancestors where id = ${id}::uuid) as found`);
  if (result.rows[0]?.found) {
    throw new AppError(409, "conflict", CYCLE_MESSAGE, { parentId: [CYCLE_MESSAGE] });
  }
}

const isEmptyValue = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Audit snapshot of the stored fields. */
function snapshot(row: OrganizationRow): Record<string, unknown> {
  const { searchText: _searchText, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => !isEmptyValue(value)));
}

// ── Create ───────────────────────────────────────────────────────────────

/** `POST /organizations`. */
export async function createOrganization(
  ctx: ServiceContext,
  input: OrganizationCreate,
): Promise<Organization> {
  requireWriter(ctx);
  const values = coreValues(input);
  if (!values.name) throw validationError({ name: ["Enter a name"] });
  if (values.ownerId === undefined && ctx.principal.kind === "user") values.ownerId = ctx.principal.id;
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    await lockDefinitionsShared(tx, "organization");
    const definitions = await loadCustomDefinitions(tx, "organization");
    const custom = applyCustomValues(definitions, input.customFields, {}, "create");
    const written = [
      ...Object.keys(values).filter(
        (key) =>
          !isEmptyValue(values[key as keyof OrganizationValues]) &&
          !(key === "ownerId" && input.ownerId === undefined),
      ),
      ...(input.tags?.length ? ["tags"] : []),
      ...custom.changed,
    ];
    await assertFieldsWritable(tx, ctx.principal, "organization", written);
    await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    if (values.parentId) await assertParent(ctx, tx, null, values.parentId);
    const [created] = await tx
      .insert(organizations)
      .values({
        ...values,
        name: values.name!,
        tags: await ensureTags(tx, input.tags ?? []),
        customFields: custom.values,
        ...createdByColumns(actorNow),
      })
      .returning();
    await refreshSearchText(tx, "organization", [created!.id]);
    await grantCreatorAccess(tx, ctx, "organization", created!.id);
    await addActivity(tx, {
      entityType: "organization",
      entityId: created!.id,
      type: "system",
      title: "Organization created",
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "create",
      entityType: "organization",
      entityId: created!.id,
      changes: snapshot(created!),
    });
    await notifyOwnerChange(tx, ctx, {
      entityType: "organization",
      entityId: created!.id,
      title: created!.name,
      previousOwnerId: null,
      newOwnerId: created!.ownerId,
    });
    await emitEvent(tx, "organization.created", await eventRepresentation(tx, created!));
    return created!;
  });
  const level = await levelOnAny(ctx.db, ctx.principal, row);
  return presentOrganization(ctx.db, ctx.principal, row, level ?? "read");
}

// ── Update ───────────────────────────────────────────────────────────────

function staleVersion() {
  return conflict("This organization was changed by someone else. Reload it and try again.");
}

/** `PATCH /organizations/{id}`: changes the fields present in the patch. */
export async function updateOrganization(
  ctx: ServiceContext,
  id: string,
  patch: OrganizationPatch,
): Promise<Organization> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "organization", id, "write", tx);
    await lockDefinitionsShared(tx, "organization");
    const current = await loadOrganizationRow(tx, id, { forUpdate: true });
    if (patch.version !== undefined && patch.version !== current.version) throw staleVersion();
    const values = coreValues(patch);
    if (patch.tags !== undefined) values.tags = await ensureTags(tx, patch.tags);
    const definitions = await loadCustomDefinitions(tx, "organization");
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
      throw forbidden("Only people who manage this organization can change its owner or team");
    }
    await assertFieldsWritable(tx, ctx.principal, "organization", [...coreChanged, ...custom.changed]);
    if (changes.ownerId || changes.teamId) await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    if (changes.parentId && values.parentId) await assertParent(ctx, tx, id, values.parentId);
    const [updated] = await tx
      .update(organizations)
      .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
      .where(eq(organizations.id, id))
      .returning();
    await refreshSearchText(tx, "organization", [id]);
    await audit(tx, ctx, { action: "update", entityType: "organization", entityId: id, changes });
    await notifyOwnerChange(tx, ctx, {
      entityType: "organization",
      entityId: id,
      title: updated!.name,
      previousOwnerId: current.ownerId,
      newOwnerId: updated!.ownerId,
    });
    await emitEvent(tx, "organization.updated", await eventRepresentation(tx, updated!));
    return updated!;
  });
  // A new owner or team can change what the principal holds.
  const after = await levelOnAny(ctx.db, ctx.principal, row);
  return presentOrganization(ctx.db, ctx.principal, row, after ?? "read");
}

// ── Delete and restore ───────────────────────────────────────────────────

/** `DELETE /organizations/{id}`: soft delete (manage access); links and children stay. */
export async function deleteOrganization(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "organization", id, "manage", tx);
    await deleteWithEvent(tx, ctx, id);
  });
}

async function deleteWithEvent(tx: DbOrTx, ctx: ServiceContext, id: string) {
  const [row] = await tx
    .update(organizations)
    .set({
      deletedAt: new Date(),
      version: sql`${organizations.version} + 1`,
      ...updatedByColumns(actorOf(ctx.principal)),
    })
    .where(and(eq(organizations.id, id), isNull(organizations.deletedAt)))
    .returning();
  if (!row) throw notFound();
  await audit(tx, ctx, { action: "delete", entityType: "organization", entityId: id });
  await emitEvent(tx, "organization.deleted", await eventRepresentation(tx, row));
}

/** `POST /organizations/{id}/restore`: brings a deleted organization back (manage access). */
export async function restoreOrganization(ctx: ServiceContext, id: string): Promise<Organization> {
  requireWriter(ctx);
  const row = await ctx.db.transaction(async (tx) => {
    const current = await loadOrganizationRow(tx, id, { includeDeleted: true, forUpdate: true });
    const level = await levelOnAny(tx, ctx.principal, current);
    if (!level) throw notFound();
    if (!levelAtLeast(level, "manage")) throw forbidden();
    if (!current.deletedAt) return current;
    const [restored] = await tx
      .update(organizations)
      .set({ deletedAt: null, version: current.version + 1, ...updatedByColumns(actorOf(ctx.principal)) })
      .where(eq(organizations.id, id))
      .returning();
    await refreshSearchText(tx, "organization", [id]);
    await audit(tx, ctx, { action: "restore", entityType: "organization", entityId: id });
    await emitEvent(tx, "organization.updated", await eventRepresentation(tx, restored!));
    return restored!;
  });
  return presentOrganization(ctx.db, ctx.principal, row, "manage");
}

// ── Bulk ─────────────────────────────────────────────────────────────────

/**
 * `POST /organizations/bulk`: tags need write access, owner, team and delete
 * need manage access. Organizations without that access are skipped.
 */
export async function bulkOrganizations(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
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
  if (fieldKey) await assertFieldsWritable(ctx.db, ctx.principal, "organization", [fieldKey]);
  const allowed = await filterAccessible(ctx, "organization", ids, needs);
  const actorNow = actorOf(ctx.principal);
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    if (action.type === "set_owner") await assertOwnerAndTeam(tx, action.ownerId, undefined);
    if (action.type === "set_team") await assertOwnerAndTeam(tx, undefined, action.teamId);
    const tagNames = action.type === "add_tags" ? await ensureTags(tx, action.tags) : [];
    for (const id of ids) {
      if (!allowed.has(id)) continue;
      if (action.type === "delete") {
        await deleteWithEvent(tx, ctx, id);
        updated++;
        continue;
      }
      const current = await loadOrganizationRow(tx, id, { forUpdate: true });
      const values: OrganizationValues = {};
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
        .update(organizations)
        .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
        .where(eq(organizations.id, id))
        .returning();
      await audit(tx, ctx, {
        action: "update",
        entityType: "organization",
        entityId: id,
        changes: { ...changes, bulk: true },
      });
      await notifyOwnerChange(tx, ctx, {
        entityType: "organization",
        entityId: id,
        title: row!.name,
        previousOwnerId: current.ownerId,
        newOwnerId: row!.ownerId,
      });
      await emitEvent(tx, "organization.updated", await eventRepresentation(tx, row!));
    }
  });
  return { updated, skipped: ids.filter((id) => !allowed.has(id)) };
}
