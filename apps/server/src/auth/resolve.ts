import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { getSetting } from "../core/settings";
import type { Db, DbOrTx } from "../db/client";
import { accounts, sessions, teamMembers, teams, users } from "../db/schema";
import type { AccessRefusal } from "./native";
import { activePolicy, checkStaffAccess } from "./staff";
import { auth } from "./auth";
import { principalForApiKey } from "./api-keys";
import type { Principal, UserPrincipal } from "./principal";

/** Correlated with the user row being read by the caller. */
export const hasPasswordAccount = sql<boolean>`exists (
  select 1 from ${accounts}
  where ${accounts.userId} = "users"."id"
    and ${accounts.providerId} = 'credential' and ${accounts.password} is not null
)`;

/** Local credentials can survive a migration, but OIDC manages its own second factor. */
export function passwordSecurity(oidc: boolean, hasPassword: boolean, enabled: boolean | null) {
  const localPassword = !oidc && hasPassword;
  const twoFactorEnabled = !oidc && Boolean(enabled);
  return {
    hasPassword: localPassword,
    twoFactorEnabled,
    needsEnrollment: localPassword && !twoFactorEnabled,
  };
}

async function staffAccount(
  db: DbOrTx,
  userId: string,
  sessionId?: string,
  staffRevision?: string | null,
  explain?: boolean,
) {
  const [user] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      hasPassword: hasPasswordAccount,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.isActive, true)));
  if (!user) return { refused: "denied" as AccessRefusal };
  const access = await checkStaffAccess(db, userId, user.role, sessionId, explain);
  if ("refused" in access) return access;
  if (sessionId && access.revision !== (staffRevision ?? null)) {
    return { refused: "expired" as AccessRefusal };
  }
  return { user, access, sessionId };
}

type StaffAccount = Exclude<Awaited<ReturnType<typeof staffAccount>>, { refused: AccessRefusal }>;

/**
 * One live decision per session or Hub credential, with the reason when the
 * person has no access now. Never reuse it across requests.
 */
export async function resolveStaff(
  db: DbOrTx,
  userId: string,
  sessionId?: string,
  staffRevision?: string | null,
) {
  const account = await staffAccount(db, userId, sessionId, staffRevision);
  if ("refused" in account) return account;
  const { user, access } = account;
  const security = passwordSecurity(Boolean(access.revision), user.hasPassword, user.twoFactorEnabled);
  const twoFactorEnrollmentRequired = security.needsEnrollment && (await getSetting(db, "requireTwoFactor"));
  return { ...account, twoFactorEnrollmentRequired };
}

/**
 * Background work needs current access and teams without interactive enrollment
 * checks. Work that can wait uses `checkUserPrincipal`. Both may ask IAM, which
 * can take seconds: better before a transaction than inside.
 */
export async function loadUserPrincipal(
  db: DbOrTx,
  userId: string,
  sessionId?: string,
  staffRevision?: string | null,
): Promise<UserPrincipal | null> {
  const account = await staffAccount(db, userId, sessionId, staffRevision);
  return "refused" in account ? null : staffPrincipal(db, account);
}

/**
 * Like `loadUserPrincipal` without a session, with the reason when the person
 * has no access now: `expired` and `unknown` can pass, `denied` does not.
 */
export async function checkUserPrincipal(
  db: DbOrTx,
  userId: string,
): Promise<UserPrincipal | { refused: AccessRefusal }> {
  const account = await staffAccount(db, userId, undefined, undefined, true);
  return "refused" in account ? account : staffPrincipal(db, account);
}

export async function staffPrincipal(
  db: DbOrTx,
  { user, access, sessionId }: StaffAccount,
): Promise<UserPrincipal> {
  const memberships =
    access.memberships ??
    (await db
      .select({ teamId: teamMembers.teamId, role: teamMembers.role })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(and(eq(teamMembers.userId, user.id), isNull(teams.archivedAt))));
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
      userId: sessions.userId,
    })
    .from(sessions)
    .where(and(eq(sessions.id, session.session.id), gt(sessions.expiresAt, new Date())));
  if (!live) return null;
  const account = await resolveStaff(db, live.userId, session.session.id, live.staffRevision);
  if ("refused" in account) return null;
  return {
    principal: await staffPrincipal(db, account),
    via: "session",
    twoFactorEnrollmentRequired: account.twoFactorEnrollmentRequired,
    expiresAt: live.expiresAt,
  };
}
