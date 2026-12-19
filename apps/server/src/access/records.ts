import { moduleVisible } from "../core/modules";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AccessLevel } from "@crm/shared/roles";
import type { ShareableType } from "@crm/shared/entities";
import type { DbOrTx } from "../db/client";
import {
  contacts,
  deals,
  emailTemplates,
  forms,
  mailings,
  objectGrants,
  organizations,
  segments,
} from "../db/schema";
import { forbidden, notFound } from "../http/errors";
import type { ServiceContext } from "../core/context";
import { accessWhere, levelFor, type Grant, type RecordScope } from "./rule";
import { levelAtLeast } from "@crm/shared/roles";

/** The table behind each shareable type. Every one has id, owner_id, team_id and deleted_at. */
export const SHAREABLE_TABLES = {
  contact: contacts,
  organization: organizations,
  deal: deals,
  segment: segments,
  form: forms,
  email_template: emailTemplates,
  mailing: mailings,
} as const satisfies Record<ShareableType, unknown>;

export async function loadGrants(db: DbOrTx, entityType: ShareableType, entityId: string): Promise<Grant[]> {
  return db
    .select({
      principalType: objectGrants.principalType,
      principalId: objectGrants.principalId,
      level: objectGrants.level,
    })
    .from(objectGrants)
    .where(and(eq(objectGrants.entityType, entityType), eq(objectGrants.entityId, entityId)));
}

function moduleFilter(entityType: ShareableType) {
  if (entityType === "deal") return moduleVisible("deals");
  if (entityType === "mailing") return moduleVisible("mailings");
  return undefined;
}

/** Owner, team and grants of an active record, or null when it does not exist or is deleted. */
export async function loadScope(
  db: DbOrTx,
  entityType: ShareableType,
  entityId: string,
  lockReference = false,
): Promise<RecordScope | null> {
  const table = SHAREABLE_TABLES[entityType];
  const query = db
    .select({ ownerId: table.ownerId, teamId: table.teamId })
    .from(table)
    .where(and(eq(table.id, entityId), isNull(table.deletedAt), moduleFilter(entityType)))
    .limit(1);
  const [row] = lockReference ? await query.for("key share") : await query;
  if (!row) return null;
  return { ...row, grants: await loadGrants(db, entityType, entityId) };
}

/**
 * Throws unless the principal holds `required` on the record. A record the
 * principal cannot read answers 404, so its existence does not leak; a
 * readable record without enough access answers 403. Returns the held level.
 */
export async function requireAccess(
  ctx: ServiceContext,
  entityType: ShareableType,
  entityId: string,
  required: AccessLevel,
  db: DbOrTx = ctx.db,
  // Writers linking to a record must finish before a merge or erasure can inventory its links.
  lockReference = false,
): Promise<AccessLevel> {
  const scope = await loadScope(db, entityType, entityId, lockReference);
  const level = scope ? levelFor(ctx.principal, scope) : null;
  if (!level) throw notFound();
  if (!levelAtLeast(level, required)) throw forbidden();
  return level;
}

/** SQL condition on a shareable table for the principal, active rows only. */
export function visibleWhere(ctx: ServiceContext, entityType: ShareableType, required: AccessLevel = "read") {
  const table = SHAREABLE_TABLES[entityType];
  return and(
    isNull(table.deletedAt),
    moduleFilter(entityType),
    accessWhere(
      ctx.principal,
      entityType,
      { id: table.id, ownerId: table.ownerId, teamId: table.teamId },
      required,
    ),
  );
}

/** Ids among `ids` the principal can access at `required`. Inside a transaction pass it as `db`. */
export async function filterAccessible(
  ctx: ServiceContext,
  entityType: ShareableType,
  ids: string[],
  required: AccessLevel = "read",
  db: DbOrTx = ctx.db,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const table = SHAREABLE_TABLES[entityType];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(sql`${table.id} = any(${`{${ids.join(",")}}`}::uuid[])`, visibleWhere(ctx, entityType, required)),
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * An API key that creates a record gets manage access to it: API keys own
 * nothing and belong to no team, so without a grant a member-role key could
 * not read back what it created. People get access through ownership.
 */
export async function grantCreatorAccess(
  db: DbOrTx,
  ctx: ServiceContext,
  entityType: ShareableType,
  entityId: string,
) {
  if (ctx.principal.kind !== "api_key") return;
  await db
    .insert(objectGrants)
    .values({
      entityType,
      entityId,
      principalType: "api_key",
      principalId: ctx.principal.id,
      level: "manage",
    })
    .onConflictDoNothing();
}
