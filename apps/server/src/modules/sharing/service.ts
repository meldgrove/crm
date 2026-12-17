import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { isShareableType, type ShareableType } from "@crm/shared/entities";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type {
  BulkSharingInput,
  SharePrincipal,
  ShareGrant,
  Sharing,
  SharingInput,
} from "@crm/shared/api/sharing";
import type { BulkResult } from "@crm/shared/api/records";
import type { DbOrTx } from "../../db/client";
import { apiKeys, objectGrants, teams, users } from "../../db/schema";
import { hasScope, requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { forbidden, notFound, validationError } from "../../http/errors";
import { SHAREABLE_TABLES, filterAccessible, loadGrants, requireAccess } from "../../access/records";
import { levelFor } from "../../access/rule";
import { TYPE_SCOPES } from "../../records/scopes";
import { param } from "../../records/sql";

/**
 * Sharing of single records: explicit grants to users, teams, API keys or
 * the whole organization, on top of owner and team access (access/rule.ts).
 */

type GrantInput = SharingInput["grants"][number];
type StoredGrant = {
  principalType: "user" | "team" | "api_key";
  principalId: string | null;
  level: AccessLevel;
};

const ORGANIZATION_LABEL = "Everyone";

function shareableType(entityType: string): ShareableType {
  if (!isShareableType(entityType)) throw notFound("Unknown record type");
  return entityType;
}

/** API input → stored form: `organization` is a team grant without team. */
function toStored(grant: GrantInput): StoredGrant {
  return grant.principalType === "organization"
    ? { principalType: "team", principalId: null, level: grant.level }
    : { principalType: grant.principalType, principalId: grant.principalId, level: grant.level };
}

const grantKey = (grant: Pick<StoredGrant, "principalType" | "principalId">) =>
  `${grant.principalType}:${grant.principalId ?? "*"}`;

async function labelsFor(db: DbOrTx, grants: StoredGrant[]): Promise<Map<string, string>> {
  const ids = (type: StoredGrant["principalType"]) =>
    grants
      .filter((grant) => grant.principalType === type && grant.principalId)
      .map((grant) => grant.principalId!);
  const labels = new Map<string, string>();
  const userIds = ids("user");
  const teamIds = ids("team");
  const keyIds = ids("api_key");
  if (userIds.length) {
    for (const row of await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, userIds))) {
      labels.set(`user:${row.id}`, row.name);
    }
  }
  if (teamIds.length) {
    for (const row of await db
      .select({ id: teams.id, name: teams.name })
      .from(teams)
      .where(inArray(teams.id, teamIds))) {
      labels.set(`team:${row.id}`, row.name);
    }
  }
  if (keyIds.length) {
    for (const row of await db
      .select({ id: apiKeys.id, name: apiKeys.name })
      .from(apiKeys)
      .where(inArray(apiKeys.id, keyIds))) {
      labels.set(`api_key:${row.id}`, row.name);
    }
  }
  return labels;
}

async function presentGrants(db: DbOrTx, grants: StoredGrant[]): Promise<ShareGrant[]> {
  const labels = await labelsFor(db, grants);
  return grants
    .map((grant): ShareGrant =>
      grant.principalType === "team" && grant.principalId === null
        ? { principalType: "organization", principalId: null, label: ORGANIZATION_LABEL, level: grant.level }
        : {
            principalType: grant.principalType,
            principalId: grant.principalId,
            label: labels.get(grantKey(grant)) ?? "Removed",
            level: grant.level,
          },
    )
    .sort((a, b) =>
      a.principalType === "organization"
        ? -1
        : b.principalType === "organization"
          ? 1
          : a.label.localeCompare(b.label),
    );
}

/** `GET /sharing/{entityType}/{id}`: owner, team and grants (read access). */
export async function getSharing(ctx: ServiceContext, entityType: string, id: string): Promise<Sharing> {
  const type = shareableType(entityType);
  requireScope(ctx, TYPE_SCOPES[type].read);
  await requireAccess(ctx, type, id, "read");
  return presentSharing(ctx.db, ctx, type, id);
}

/** Owner, team and grants of a record, and whether the principal may change them now. */
async function presentSharing(
  db: DbOrTx,
  ctx: ServiceContext,
  type: ShareableType,
  id: string,
): Promise<Sharing> {
  const table = SHAREABLE_TABLES[type];
  const [row] = await db
    .select({ ownerId: table.ownerId, teamId: table.teamId })
    .from(table)
    .where(eq(table.id, id));
  const [owner] = row?.ownerId
    ? await db.select({ id: users.id, label: users.name }).from(users).where(eq(users.id, row.ownerId))
    : [];
  const [team] = row?.teamId
    ? await db.select({ id: teams.id, label: teams.name }).from(teams).where(eq(teams.id, row.teamId))
    : [];
  const grants = await loadGrants(db, type, id);
  const level = row ? levelFor(ctx.principal, { ...row, grants }) : null;
  return {
    owner: owner ?? null,
    team: team ?? null,
    grants: await presentGrants(db, grants),
    // Changing the sharing also needs the type's write scope.
    canManage: level !== null && levelAtLeast(level, "manage") && hasScope(ctx, TYPE_SCOPES[type].write),
  };
}

const RANK: Record<AccessLevel, number> = { read: 1, write: 2, manage: 3 };

/**
 * Checks grants: valid shape, no principal twice, principals exist (active
 * users, teams that are not archived, API keys that are not revoked). Only
 * administrators may add API key grants.
 */
async function checkGrants(db: DbOrTx, ctx: ServiceContext, grants: StoredGrant[], existing: StoredGrant[]) {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const grant of grants) {
    const key = grantKey(grant);
    if (seen.has(key)) issues.push("Each person, team or key can appear only once");
    seen.add(key);
    if (grant.principalType !== "team" && grant.principalId === null) issues.push("Choose who to share with");
  }
  const ids = (type: StoredGrant["principalType"]) =>
    grants
      .filter((grant) => grant.principalType === type && grant.principalId)
      .map((grant) => grant.principalId!);
  const userIds = ids("user");
  const teamIds = ids("team");
  const keyIds = ids("api_key");
  const found = new Set<string>();
  if (userIds.length) {
    const rows = await db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, userIds), eq(users.isActive, true)));
    rows.forEach((row) => found.add(`user:${row.id}`));
  }
  if (teamIds.length) {
    const rows = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(inArray(teams.id, teamIds), isNull(teams.archivedAt)));
    rows.forEach((row) => found.add(`team:${row.id}`));
  }
  if (keyIds.length) {
    const rows = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(inArray(apiKeys.id, keyIds), isNull(apiKeys.revokedAt)));
    rows.forEach((row) => found.add(`api_key:${row.id}`));
  }
  for (const grant of grants) {
    if (grant.principalId && !found.has(grantKey(grant))) {
      issues.push(
        `Unknown or inactive ${grant.principalType === "api_key" ? "API key" : grant.principalType}`,
      );
    }
  }
  if (issues.length > 0) throw validationError({ grants: [...new Set(issues)] });
  const before = new Map(existing.map((grant) => [grantKey(grant), grant.level]));
  // New for a key, or a higher level than it had.
  const newKeyGrant = grants.some((grant) => {
    const level = before.get(grantKey(grant));
    return grant.principalType === "api_key" && (!level || RANK[grant.level] > RANK[level]);
  });
  if (newKeyGrant && !roleAtLeast(ctx.principal.role, "admin"))
    throw forbidden("Only administrators can share with API keys");
}

const auditForm = (grants: StoredGrant[]) =>
  grants.map((grant) => ({
    principalType: grant.principalType,
    principalId: grant.principalId,
    level: grant.level,
  }));

/**
 * One sharing change of a record at a time. Grants are replaced as a set: a
 * change that ran next to another would bring back what the other removed.
 */
async function lockSharing(tx: DbOrTx, type: ShareableType, id: string) {
  const table = SHAREABLE_TABLES[type];
  await tx.select({ id: table.id }).from(table).where(eq(table.id, id)).for("no key update");
}

async function writeGrants(
  db: DbOrTx,
  ctx: ServiceContext,
  type: ShareableType,
  id: string,
  grants: StoredGrant[],
) {
  await db.delete(objectGrants).where(and(eq(objectGrants.entityType, type), eq(objectGrants.entityId, id)));
  if (grants.length === 0) return;
  await db.insert(objectGrants).values(
    grants.map((grant) => ({
      entityType: type,
      entityId: id,
      principalType: grant.principalType,
      principalId: grant.principalId,
      level: grant.level,
      createdBy: ctx.principal.kind === "user" ? ctx.principal.id : null,
    })),
  );
}

/** `PUT /sharing/{entityType}/{id}`: replaces every grant (manage access). Security audit. */
export async function replaceSharing(
  ctx: ServiceContext,
  entityType: string,
  id: string,
  input: SharingInput,
): Promise<Sharing> {
  const type = shareableType(entityType);
  requireScope(ctx, TYPE_SCOPES[type].write);
  const grants = input.grants.map(toStored);
  // Answered from the transaction: the change may remove the caller's own access.
  return ctx.db.transaction(async (tx) => {
    await lockSharing(tx, type, id);
    await requireAccess(ctx, type, id, "manage", tx, true);
    const before = await loadGrants(tx, type, id);
    await checkGrants(tx, ctx, grants, before);
    await writeGrants(tx, ctx, type, id, grants);
    await audit(tx, ctx, {
      action: "sharing.updated",
      category: "security",
      entityType: type,
      entityId: id,
      changes: { before: auditForm(before), after: auditForm(grants) },
    });
    return presentSharing(tx, ctx, type, id);
  });
}

/**
 * `POST /sharing/{entityType}/bulk`: adds the grants to each record the
 * principal manages; an existing grant for the same principal keeps the
 * higher level. Records without manage access are skipped.
 */
export async function bulkShare(
  ctx: ServiceContext,
  entityType: string,
  input: BulkSharingInput,
): Promise<BulkResult> {
  const type = shareableType(entityType);
  requireScope(ctx, TYPE_SCOPES[type].write);
  // Sorted, so that two bulk changes lock the same records in the same order.
  const ids = [...new Set(input.ids.map((id) => id.toLowerCase()))].sort();
  const additions = input.grants.map(toStored);
  const manageable = await filterAccessible(ctx, type, ids, "manage");
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    await checkGrants(tx, ctx, additions, []);
    for (const id of ids) {
      if (!manageable.has(id)) continue;
      await lockSharing(tx, type, id);
      await requireAccess(ctx, type, id, "manage", tx, true);
      const before = await loadGrants(tx, type, id);
      const merged = new Map(before.map((grant) => [grantKey(grant), grant as StoredGrant]));
      for (const grant of additions) {
        const current = merged.get(grantKey(grant));
        if (!current || RANK[grant.level] > RANK[current.level]) merged.set(grantKey(grant), grant);
      }
      const after = [...merged.values()];
      if (JSON.stringify(auditForm(after)) === JSON.stringify(auditForm(before))) {
        updated++;
        continue;
      }
      await writeGrants(tx, ctx, type, id, after);
      await audit(tx, ctx, {
        action: "sharing.updated",
        category: "security",
        entityType: type,
        entityId: id,
        changes: { before: auditForm(before), after: auditForm(after), bulk: true },
      });
      updated++;
    }
  });
  return { updated, skipped: ids.filter((id) => !manageable.has(id)) };
}

const PICKER_LIMIT = 50;

function nameLike(column: unknown, q: string | undefined) {
  if (!q) return sql`true`;
  const escaped = q.replace(/[\\%_]/g, (match) => `\\${match}`);
  return sql`crm_fold(${column}) like '%' || crm_fold(${param.text(escaped)}) || '%'`;
}

/**
 * `GET /sharing/principals`: people (active), teams (not archived) and, for
 * administrators, API keys (not revoked or expired) to share with.
 */
export async function listSharePrincipals(
  ctx: ServiceContext,
  query: { q?: string; types?: string },
): Promise<SharePrincipal[]> {
  requireScope(ctx, "metadata:read");
  const requested = (query.types ?? "user,team")
    .split(",")
    .map((type) => type.trim())
    .filter(Boolean);
  const unknown = requested.filter((type) => !["user", "team", "api_key"].includes(type));
  if (unknown.length > 0) throw validationError({ types: [`Unknown types: ${unknown.join(", ")}`] });
  if (requested.includes("api_key") && !roleAtLeast(ctx.principal.role, "admin")) {
    throw forbidden("Only administrators can list API keys");
  }
  const q = query.q?.trim() || undefined;
  const results: SharePrincipal[] = [];
  if (requested.includes("user")) {
    const rows = await ctx.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(eq(users.isActive, true), or(nameLike(users.name, q), nameLike(users.email, q))))
      .orderBy(asc(sql`lower(${users.name})`))
      .limit(PICKER_LIMIT);
    results.push(
      ...rows.map((row) => ({
        principalType: "user" as const,
        id: row.id,
        label: row.name,
        detail: row.email,
      })),
    );
  }
  if (requested.includes("team")) {
    const rows = await ctx.db
      .select({ id: teams.id, name: teams.name, description: teams.description })
      .from(teams)
      .where(and(isNull(teams.archivedAt), nameLike(teams.name, q)))
      .orderBy(asc(sql`lower(${teams.name})`))
      .limit(PICKER_LIMIT);
    results.push(
      ...rows.map((row) => ({
        principalType: "team" as const,
        id: row.id,
        label: row.name,
        detail: row.description,
      })),
    );
  }
  if (requested.includes("api_key")) {
    const rows = await ctx.db
      .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix })
      .from(apiKeys)
      .where(
        and(
          isNull(apiKeys.revokedAt),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
          nameLike(apiKeys.name, q),
        ),
      )
      .orderBy(asc(sql`lower(${apiKeys.name})`))
      .limit(PICKER_LIMIT);
    results.push(
      ...rows.map((row) => ({
        principalType: "api_key" as const,
        id: row.id,
        label: row.name,
        detail: row.prefix,
      })),
    );
  }
  return results;
}
