import { roleAtLeast } from "@crm/shared/roles";
import { or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { ACCESS_LEVELS, levelAtLeast, type AccessLevel, type Role } from "@crm/shared/roles";
import type { ShareableType } from "@crm/shared/entities";
import type { Principal } from "../auth/principal";

/**
 * The access rule: which level a principal holds on a record.
 *
 * - Administrators and the system hold `manage` on everything.
 * - Viewers hold at most `read`.
 * - The owner holds `manage`.
 * - Team members hold `write` on their team's records; team leads and
 *   managers hold `manage`.
 * - Grants (object_grants) give a user, a team, an API key, or the whole
 *   organization (team grant without id) a level on one record.
 *
 * The rule exists twice, side by side: `levelFor` judges a loaded record in
 * memory, `accessWhere` states the same condition in SQL for lists.
 * rule.test.ts runs one matrix through both.
 */

const ROLE_CEILING: Record<Role, AccessLevel> = {
  viewer: "read",
  member: "manage",
  manager: "manage",
  admin: "manage",
  superadmin: "manage",
};

export function roleAllows(role: Role, required: AccessLevel): boolean {
  return levelAtLeast(ROLE_CEILING[role], required);
}

export type Grant = {
  principalType: "user" | "team" | "api_key";
  principalId: string | null;
  level: AccessLevel;
};

export type RecordScope = { ownerId: string | null; teamId: string | null; grants: readonly Grant[] };

const RANK: Record<AccessLevel, number> = { read: 1, write: 2, manage: 3 };
const max = (a: AccessLevel | null, b: AccessLevel | null) =>
  a === null ? b : b === null ? a : RANK[a] >= RANK[b] ? a : b;

function teamLevel(principal: Principal, teamId: string): AccessLevel | null {
  if (principal.kind !== "user" || !principal.teamIds.includes(teamId)) return null;
  return principal.role === "manager" || principal.leadTeamIds.includes(teamId) ? "manage" : "write";
}

/** The highest level the principal holds on a record, or null. */
export function levelFor(principal: Principal, scope: RecordScope): AccessLevel | null {
  if (principal.kind === "system" || roleAtLeast(principal.role, "admin")) return "manage";
  let level: AccessLevel | null = null;
  if (principal.kind === "user" && scope.ownerId === principal.id) level = "manage";
  if (scope.teamId) level = max(level, teamLevel(principal, scope.teamId));
  for (const grant of scope.grants) {
    const applies =
      (grant.principalType === "user" && principal.kind === "user" && grant.principalId === principal.id) ||
      (grant.principalType === "api_key" &&
        principal.kind === "api_key" &&
        grant.principalId === principal.id) ||
      (grant.principalType === "team" &&
        (grant.principalId === null ||
          (principal.kind === "user" && principal.teamIds.includes(grant.principalId))));
    if (applies) level = max(level, grant.level);
  }
  if (level === null) return null;
  // The role caps the level: viewers can only read.
  return RANK[level] > RANK[ROLE_CEILING[principal.role]] ? ROLE_CEILING[principal.role] : level;
}

export function permits(principal: Principal, scope: RecordScope, required: AccessLevel): boolean {
  return levelAtLeast(levelFor(principal, scope), required);
}

export type AccessColumns = { id: SQLWrapper; ownerId?: SQLWrapper; teamId?: SQLWrapper };

const uuidArray = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * SQL condition: the principal holds at least `required` on the row. Use it
 * in every query that lists or loads records for a principal.
 */
export function accessWhere(
  principal: Principal,
  entityType: ShareableType,
  columns: AccessColumns,
  required: AccessLevel,
): SQL {
  return or(...accessClauses(principal, entityType, columns, required)) ?? sql`false`;
}

/**
 * The same condition split into parts that exclude each other, to count every
 * row once: a record the person owns and that is also shared with them counts
 * in the first part only. Each part can use an index of its own, which
 * PostgreSQL can't do for the parts joined by `or`. `fewGrants` looks up the
 * shared records one by one, which is fast for a few thousand at most.
 */
export function accessParts(
  principal: Principal,
  entityType: ShareableType,
  columns: AccessColumns,
  required: AccessLevel,
  options: { fewGrants?: boolean } = {},
): SQL[] {
  const clauses = accessClauses(principal, entityType, columns, required, options.fewGrants);
  return clauses.map((clause, index) =>
    sql.join(
      [clause, ...clauses.slice(0, index).map((earlier) => sql`(${earlier}) is not true`)],
      sql` and `,
    ),
  );
}

/** Any of these conditions gives the access; none of them: no access. */
function accessClauses(
  principal: Principal,
  entityType: ShareableType,
  columns: AccessColumns,
  required: AccessLevel,
  fewGrants = false,
): SQL[] {
  if (principal.kind === "system" || roleAtLeast(principal.role, "admin")) return [sql`true`];
  if (!roleAllows(principal.role, required)) return [];
  const clauses: SQL[] = [];
  if (principal.kind === "user") {
    if (columns.ownerId) clauses.push(sql`${columns.ownerId} = ${principal.id}`);
    if (columns.teamId) {
      const teams =
        required === "manage" && principal.role !== "manager" ? principal.leadTeamIds : principal.teamIds;
      if (teams.length > 0) clauses.push(sql`${columns.teamId} = any(${uuidArray(teams)})`);
    }
  }
  const granted = grantedIds(principal, entityType, required);
  clauses.push(fewGrants ? sql`${columns.id} = any(array${granted})` : sql`${columns.id} in ${granted}`);
  return clauses;
}

/** SQL subquery: the ids of the records shared with the principal (deleted ones too, some twice). */
export function grantedIds(principal: Principal, entityType: ShareableType, required: AccessLevel): SQL {
  const levels = ACCESS_LEVELS.filter((level) => levelAtLeast(level, required));
  const levelList = sql.join(
    levels.map((level) => sql`${level}::access_level`),
    sql`, `,
  );
  const teamGrant =
    principal.kind === "user" && principal.teamIds.length > 0
      ? sql`(g.principal_id is null or g.principal_id = any(${uuidArray(principal.teamIds)}))`
      : sql`g.principal_id is null`;
  const direct = principal.kind === "user" ? sql`'user'` : sql`'api_key'`;
  return sql`(
    select g.entity_id from object_grants g
    where g.entity_type = ${entityType}
      and g.level in (${levelList})
      and (
        (g.principal_type = ${direct}::grant_principal_type and g.principal_id = ${principal.id})
        or (g.principal_type = 'team' and ${teamGrant})
      )
  )`;
}
