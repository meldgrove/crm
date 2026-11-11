/**
 * Roles, access levels and API scopes. One definition for the server's access
 * rule and the web app's affordances (which buttons to show).
 */
export const ROLES = ["viewer", "member", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, manager: 2, admin: 3 };

/** True when `role` is `required` or higher. */
export function roleAtLeast(role: Role, required: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

/** Access levels on a single record, ascending. */
export const ACCESS_LEVELS = ["read", "write", "manage"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

const LEVEL_RANK: Record<AccessLevel, number> = { read: 1, write: 2, manage: 3 };

/** True when `level` satisfies `required`. No access satisfies nothing. */
export function levelAtLeast(level: AccessLevel | null | undefined, required: AccessLevel): boolean {
  return level != null && LEVEL_RANK[level] >= LEVEL_RANK[required];
}

export const TEAM_ROLES = ["member", "lead"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/**
 * Scopes an API key can hold. A key also has a role; a request needs both the
 * scope and the role to succeed.
 */
export const API_SCOPES = [
  "contacts:read",
  "contacts:write",
  "organizations:read",
  "organizations:write",
  "deals:read",
  "deals:write",
  "meetings:read",
  "meetings:write",
  "events:read",
  "events:write",
  "forms:read",
  "forms:write",
  "segments:read",
  "segments:write",
  "mailings:read",
  "mailings:write",
  "activities:read",
  "activities:write",
  "metadata:read",
] as const;
export type ApiScope = (typeof API_SCOPES)[number];
