import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { getSetting } from "../core/settings";
import type { Db, DbOrTx } from "../db/client";
import { accounts, sessions, teamMembers, teams, users } from "../db/schema";
import { activePolicy, staffAccess } from "./staff";
import { auth } from "./auth";
import { principalForApiKey } from "./api-keys";
import type { Principal, UserPrincipal } from "./principal";

/** Correlated with the user row being read by the caller. */
export const hasPasswordAccount = sql<boolean>`exists (
  select 1 from ${accounts}
  where ${accounts.userId} = "users"."id"
    and ${accounts.providerId} = 'credential' and ${accounts.password} is not null
)`;

/** Loads a user principal with active team memberships, or null for unknown or deactivated users. */
export async function loadUserPrincipal(
  db: DbOrTx,
  userId: string,
  sessionId?: string,
  staffRevision?: string | null,
): Promise<UserPrincipal | null> {
  const [user] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!user?.isActive) return null;
  const access = await staffAccess(db, userId, user.role, sessionId);
  if (!access || (sessionId && access.revision !== (staffRevision ?? null))) return null;
  const memberships =
    access.memberships ??
    (await db
      .select({ teamId: teamMembers.teamId, role: teamMembers.role })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(and(eq(teamMembers.userId, userId), isNull(teams.archivedAt))));
  return {
    kind: "user",
    id: user.id,
    role: access.role ?? user.role,
    oidc: access.revision ? (access.memberships ? "groups" : "local") : undefined,
    name: user.name,
    email: user.email,
    teamIds: memberships.map((membership) => membership.teamId),
    leadTeamIds: memberships
      .filter((membership) => membership.role === "lead")
      .map((membership) => membership.teamId),
    sessionId,
  };
}

/** Selects bearer authentication, including invalid tokens that must never fall back to cookies. */
export function bearerToken(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  if (authorization === null) return null;
  // A malformed or repeated Authorization header cannot select the session cookie.
  return /^Bearer +([^,\s]+)$/i.exec(authorization)?.[1] ?? "";
}

/**
 * The principal of a request: an API key from `Authorization: Bearer`, or the
 * session cookie. Null when neither is valid.
 */
export async function resolvePrincipal(
  db: Db,
  headers: Headers,
): Promise<
  | { principal: Principal; via: "api_key" }
  | { principal: UserPrincipal; via: "session"; twoFactorEnrollmentRequired: boolean; expiresAt: Date }
  | null
> {
  const token = bearerToken(headers);
  if (token !== null) {
    const principal = await principalForApiKey(db, token);
    return principal ? { principal, via: "api_key" } : null;
  }
  if (!headers.has("cookie")) return null;
  // Better Auth's sliding seven-day credential session must never extend
  // a session bound to the much shorter lifetime of an ID token.
  const disableRefresh = (await activePolicy(db))?.policy.mode !== "migration";
  const session = await auth().api.getSession({ headers, query: { disableRefresh } });
  if (!session) return null;
  // The session cookie cache can outlive a revoked session by up to a minute;
  // checking the row makes revocation and deactivation immediate.
  const [live] = await db
    .select({
      staffRevision: sessions.staffRevision,
      expiresAt: sessions.expiresAt,
      twoFactorEnabled: users.twoFactorEnabled,
      hasPassword: hasPasswordAccount,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, session.session.id), gt(sessions.expiresAt, new Date())));
  if (!live) return null;
  const principal = await loadUserPrincipal(db, session.user.id, session.session.id, live.staffRevision);
  if (!principal) return null;
  // Use the current user row so enrollment and disabling two-factor take effect immediately.
  const twoFactorEnrollmentRequired =
    !principal.oidc &&
    !live.twoFactorEnabled &&
    live.hasPassword &&
    (await getSetting(db, "requireTwoFactor"));
  return { principal, via: "session", twoFactorEnrollmentRequired, expiresAt: live.expiresAt };
}
