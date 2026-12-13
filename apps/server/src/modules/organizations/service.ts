import { roleAtLeast } from "@crm/shared/roles";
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
import { requireAccess } from "../../access/records";
import { AppError, conflict, forbidden, notFound, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { lockDefinitionsShared } from "../../records/locks";
import { readableBy } from "../../records/sql";
import { ensureTags } from "../../records/tags";
import {
  assertOwnerAndTeam,
  bulkRecords,
  deleteRecord,
  levelOnRecord,
  requireRecordWriter,
  restoreRecord,
  type RecordWriter,
} from "../../records/lifecycle";
import { organizationType } from "../../records/types/organization";
import { notifyOwnerChange } from "../../core/notify";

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

/** Core text fields people and integrations write directly. */
export const TEXT_FIELDS = [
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

/** `GET /organizations/{id}`. Administrators can also read deleted organizations. */
export async function getOrganization(ctx: ServiceContext, id: string): Promise<Organization> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadOrganizationRow(ctx.db, id, {
    includeDeleted: roleAtLeast(ctx.principal.role, "admin"),
  });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "organization", id, "read");
  return presentOrganization(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

/** API keys need the write scope; viewers can't change records. */
export function requireWriter(ctx: ServiceContext) {
  requireRecordWriter(ctx, "organization");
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

const CYCLE_MESSAGE = "The parent can't be this organization or one of the organizations below it";

/**
 * Checks a new parent: an active organization the principal can read that
 * is neither the organization itself nor one of its descendants (deleted
 * ones included, so a restore can't close a cycle). Hierarchy changes are
 * serialized, so two concurrent changes can't form a cycle together.
 */
export async function assertParent(ctx: ServiceContext, tx: DbOrTx, id: string | null, parentId: string) {
  if (parentId === id) throw new AppError(409, "conflict", CYCLE_MESSAGE, { parentId: [CYCLE_MESSAGE] });
  try {
    await requireAccess(ctx, "organization", parentId, "read", tx, true);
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
  const level = await levelOnRecord(ctx.db, ctx.principal, "organization", row);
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
  const after = await levelOnRecord(ctx.db, ctx.principal, "organization", row);
  return presentOrganization(ctx.db, ctx.principal, row, after ?? "read");
}

// ── Delete, restore and bulk (records/lifecycle.ts) ──────────────────────

export const organizationWriter: RecordWriter<OrganizationRow> = {
  definition: organizationType,
  lock: (db, id, options) => loadOrganizationRow(db, id, { ...options, forUpdate: true }),
  representation: eventRepresentation,
  title: (row) => row.name,
};

/** `DELETE /organizations/{id}`: soft delete (manage access); links and children stay. */
export function deleteOrganization(ctx: ServiceContext, id: string): Promise<void> {
  return deleteRecord(ctx, organizationWriter, id);
}

/** `POST /organizations/{id}/restore`: brings a deleted organization back (manage access). */
export async function restoreOrganization(ctx: ServiceContext, id: string): Promise<Organization> {
  const row = await restoreRecord(ctx, organizationWriter, id);
  return presentOrganization(ctx.db, ctx.principal, row, "manage");
}

/**
 * `POST /organizations/bulk`: tags need write access, owner, team and delete
 * need manage access. Organizations without that access are skipped.
 */
export function bulkOrganizations(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
  return bulkRecords(ctx, organizationWriter, input);
}
