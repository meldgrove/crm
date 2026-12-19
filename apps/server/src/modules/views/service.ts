import { moduleEnabled } from "../../core/modules";
import { and, asc, eq, or, sql } from "drizzle-orm";
import type { RecordType } from "@crm/shared/entities";
import { roleAtLeast } from "@crm/shared/roles";
import type { SavedView, SavedViewInput } from "@crm/shared/api/views";
import type { z } from "zod";
import type { savedViewPatchSchema } from "@crm/shared/api/views";
import type { DbOrTx } from "../../db/client";
import { savedViewDefaults, savedViews, users } from "../../db/schema";
import { requireUser, type ServiceContext } from "../../core/context";
import { forbidden, notFound, validationError } from "../../http/errors";
import { checkFilterState } from "../../records/filters";
import { loadFieldSet } from "../../records/fields";
import { isRegisteredType, recordType } from "../../records/registry";
import { requireAnyScope, TYPE_SCOPES } from "../../records/scopes";

/**
 * Saved views: named list configurations (filters, columns, sort). Everyone
 * sees their own views and the shared ones; owners and administrators change
 * them. Each person may pick one default view per list.
 */

type ViewRow = typeof savedViews.$inferSelect & { ownerName: string | null };
export type SavedViewPatch = z.infer<typeof savedViewPatchSchema>;

const viewColumns = {
  id: savedViews.id,
  entityType: savedViews.entityType,
  name: savedViews.name,
  filters: savedViews.filters,
  columns: savedViews.columns,
  sort: savedViews.sort,
  settings: savedViews.settings,
  isShared: savedViews.isShared,
  ownerId: savedViews.ownerId,
  teamId: savedViews.teamId,
  createdAt: savedViews.createdAt,
  updatedAt: savedViews.updatedAt,
  ownerName: users.name,
};

function principalUserId(ctx: ServiceContext): string | null {
  return ctx.principal.kind === "user" ? ctx.principal.id : null;
}

function canEdit(ctx: ServiceContext, row: Pick<ViewRow, "ownerId">): boolean {
  return (
    ctx.principal.kind === "user" &&
    (roleAtLeast(ctx.principal.role, "admin") || row.ownerId === ctx.principal.id)
  );
}

function toView(ctx: ServiceContext, row: ViewRow, defaultId: string | null): SavedView {
  return {
    id: row.id,
    entityType: row.entityType as RecordType,
    name: row.name,
    filters: row.filters,
    columns: row.columns,
    sort: row.sort ?? null,
    settings: row.settings,
    isShared: row.isShared,
    owner: { id: row.ownerId, label: row.ownerName ?? "" },
    isDefault: row.id === defaultId,
    canEdit: canEdit(ctx, row),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Views the principal may see: their own and shared ones. */
function visibleViews(ctx: ServiceContext) {
  const userId = principalUserId(ctx);
  return userId
    ? or(eq(savedViews.isShared, true), eq(savedViews.ownerId, userId))
    : eq(savedViews.isShared, true);
}

async function defaultViewId(db: DbOrTx, userId: string | null, entityType: string): Promise<string | null> {
  if (!userId) return null;
  const [row] = await db
    .select({ viewId: savedViewDefaults.viewId })
    .from(savedViewDefaults)
    .where(and(eq(savedViewDefaults.userId, userId), eq(savedViewDefaults.entityType, entityType)));
  return row?.viewId ?? null;
}

async function loadVisible(
  ctx: ServiceContext,
  id: string,
  db: DbOrTx = ctx.db,
  options: { evenIfHidden?: boolean } = {},
): Promise<ViewRow> {
  const [row] = await db
    .select(viewColumns)
    .from(savedViews)
    .leftJoin(users, eq(users.id, savedViews.ownerId))
    .where(and(eq(savedViews.id, id), options.evenIfHidden ? undefined : visibleViews(ctx)));
  if (!row || (row.entityType === "deal" && !(await moduleEnabled("deals", db))))
    throw notFound("This view no longer exists");
  return row;
}

async function present(ctx: ServiceContext, row: ViewRow): Promise<SavedView> {
  return toView(ctx, row, await defaultViewId(ctx.db, principalUserId(ctx), row.entityType));
}

/** `GET /views?entityType=`. */
export async function listViews(ctx: ServiceContext, entityType: RecordType): Promise<SavedView[]> {
  if (entityType === "deal" && !(await moduleEnabled("deals", ctx.db))) throw notFound();
  requireAnyScope(ctx, ["metadata:read", TYPE_SCOPES[entityType].read]);
  const rows = await ctx.db
    .select(viewColumns)
    .from(savedViews)
    .leftJoin(users, eq(users.id, savedViews.ownerId))
    .where(and(eq(savedViews.entityType, entityType), visibleViews(ctx)))
    .orderBy(asc(sql`lower(${savedViews.name})`), asc(savedViews.id));
  const defaultId = await defaultViewId(ctx.db, principalUserId(ctx), entityType);
  return rows.map((row) => toView(ctx, row, defaultId));
}

/**
 * Filters, columns and sort must fit the type's fields (archived custom
 * fields included, so older views stay valid). Types without a registered
 * record definition are stored as sent.
 */
async function checkLayout(
  db: DbOrTx,
  entityType: string,
  layout: Pick<SavedViewPatch, "filters" | "columns" | "sort">,
) {
  if (!isRegisteredType(entityType)) return;
  const set = await loadFieldSet(db, recordType(entityType));
  if (layout.filters) checkFilterState(set, layout.filters);
  const unknown = (layout.columns ?? []).filter((column) => !set.byKey.has(column.key));
  if (unknown.length > 0) {
    throw validationError({
      columns: [`Unknown columns: ${unknown.map((column) => column.key).join(", ")}`],
    });
  }
  if (layout.sort) {
    const field = set.byKey.get(layout.sort.field);
    if (!field?.sortable) throw validationError({ sort: [`Can't sort by ${layout.sort.field}`] });
  }
}

function checkSharing(ctx: ServiceContext, isShared: boolean | undefined) {
  if (isShared && !roleAtLeast(ctx.principal.role, "member")) {
    throw forbidden("Viewers can save views for themselves only");
  }
}

export async function createView(ctx: ServiceContext, input: SavedViewInput): Promise<SavedView> {
  const user = requireUser(ctx);
  checkSharing(ctx, input.isShared);
  if (input.entityType === "deal" && !(await moduleEnabled("deals", ctx.db))) throw notFound();
  await checkLayout(ctx.db, input.entityType, input);
  const [row] = await ctx.db
    .insert(savedViews)
    .values({
      entityType: input.entityType,
      name: input.name,
      filters: input.filters,
      columns: input.columns,
      sort: input.sort,
      settings: input.settings ?? {},
      isShared: input.isShared ?? false,
      ownerId: user.id,
    })
    .returning({ id: savedViews.id });
  return present(ctx, await loadVisible(ctx, row!.id));
}

async function loadEditable(ctx: ServiceContext, id: string): Promise<ViewRow> {
  requireUser(ctx);
  const row = await loadVisible(ctx, id);
  if (!canEdit(ctx, row)) throw forbidden("Only the owner of a view or an administrator can change it");
  return row;
}

export async function updateView(ctx: ServiceContext, id: string, patch: SavedViewPatch): Promise<SavedView> {
  const row = await loadEditable(ctx, id);
  checkSharing(ctx, patch.isShared);
  await checkLayout(ctx.db, row.entityType, patch);
  await ctx.db
    .update(savedViews)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.filters !== undefined ? { filters: patch.filters } : {}),
      ...(patch.columns !== undefined ? { columns: patch.columns } : {}),
      ...(patch.sort !== undefined ? { sort: patch.sort } : {}),
      ...(patch.settings !== undefined ? { settings: patch.settings } : {}),
      ...(patch.isShared !== undefined ? { isShared: patch.isShared } : {}),
      updatedAt: new Date(),
    })
    .where(eq(savedViews.id, id));
  if (patch.isShared === false) {
    // Others can no longer see it, so it stops being their default.
    await ctx.db
      .delete(savedViewDefaults)
      .where(and(eq(savedViewDefaults.viewId, id), sql`${savedViewDefaults.userId} <> ${row.ownerId}`));
  }
  // An administrator who stopped sharing someone else's view no longer sees it, but gets the result.
  return present(ctx, await loadVisible(ctx, id, ctx.db, { evenIfHidden: true }));
}

/** Deleting a view removes it as everyone's default. */
export async function deleteView(ctx: ServiceContext, id: string): Promise<void> {
  await loadEditable(ctx, id);
  await ctx.db.delete(savedViews).where(eq(savedViews.id, id));
}

/** `PUT /views/{id}/default`: the person's default view for the view's list. */
export async function setDefaultView(ctx: ServiceContext, id: string): Promise<SavedView> {
  const user = requireUser(ctx);
  const row = await loadVisible(ctx, id);
  await ctx.db
    .insert(savedViewDefaults)
    .values({ userId: user.id, entityType: row.entityType, viewId: id })
    .onConflictDoUpdate({
      target: [savedViewDefaults.userId, savedViewDefaults.entityType],
      set: { viewId: id },
    });
  return present(ctx, row);
}

/** `DELETE /views/default/{entityType}`: back to the list's usual settings. */
export async function clearDefaultView(ctx: ServiceContext, entityType: RecordType): Promise<void> {
  const user = requireUser(ctx);
  await ctx.db
    .delete(savedViewDefaults)
    .where(and(eq(savedViewDefaults.userId, user.id), eq(savedViewDefaults.entityType, entityType)));
}
