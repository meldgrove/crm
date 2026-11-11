import { and, eq, gt, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { sessions, teamMembers, teams, users } from "../db/schema";
import { auth } from "./auth";
import { principalForApiKey } from "./api-keys";
import type { Principal, UserPrincipal } from "./principal";

/** Loads a user principal with active team memberships, or null for unknown or deactivated users. */
export async function loadUserPrincipal(
  db: Db,
  userId: string,
  sessionId?: string,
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
  const memberships = await db
    .select({ teamId: teamMembers.teamId, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, userId), isNull(teams.archivedAt)));
  return {
    kind: "user",
    id: user.id,
    role: user.role,
    name: user.name,
    email: user.email,
    teamIds: memberships.map((membership) => membership.teamId),
    leadTeamIds: memberships
      .filter((membership) => membership.role === "lead")
      .map((membership) => membership.teamId),
    sessionId,
  };
}

/**
 * The principal of a request: an API key from `Authorization: Bearer`, or the
 * session cookie. Null when neither is valid.
 */
export async function resolvePrincipal(
  db: Db,
  headers: Headers,
): Promise<{ principal: Principal; via: "api_key" | "session" } | null> {
  const authorization = headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    const principal = await principalForApiKey(db, authorization.slice(7).trim());
    return principal ? { principal, via: "api_key" } : null;
  }
  const session = await auth().api.getSession({ headers });
  if (!session) return null;
  // The session cookie cache can outlive a revoked session by up to a minute;
  // checking the row makes revocation and deactivation immediate.
  const [live] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, session.session.id), gt(sessions.expiresAt, new Date())));
  if (!live) return null;
  const principal = await loadUserPrincipal(db, session.user.id, session.session.id);
  return principal ? { principal, via: "session" } : null;
}
