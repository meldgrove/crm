import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  approvedIdentity,
  nativeRefusal,
  nativeSessionSeconds,
  signedOutRefusal,
  unchanged,
  type AccessRefusal,
} from "./native";
import { ROLES, type Role } from "@crm/shared/roles";
import { config } from "../config";
import type { DbOrTx, Tx } from "../db/client";
import {
  hubGrants,
  sessions,
  staffLinks,
  staffPolicies,
  teams,
  users,
  type Membership,
  type StaffPolicy,
} from "../db/schema";
import { recordSecurityEvent } from "./security-events";

export async function activePolicy(db: DbOrTx) {
  const [row] = await db.select().from(staffPolicies).where(eq(staffPolicies.active, true));
  return config().IAM_NATIVE && row?.policy.mode === "migration" ? undefined : row;
}

export function configured(policy: StaffPolicy | undefined) {
  const settings = config();
  if (
    !policy ||
    policy.mode === "migration" ||
    !settings.oidcEnabled ||
    policy.issuer !== settings.OIDC_ISSUER ||
    policy.clientId !== settings.OIDC_CLIENT_ID
  )
    return false;
  if (policy.mode === "local") return !settings.IAM_NATIVE;
  if (Boolean(policy.native) !== settings.IAM_NATIVE) return false;
  if (settings.IAM_BUNDLED)
    return (
      !policy.pilot &&
      policy.bundled?.iamOrigin === settings.IAM_ORIGIN &&
      policy.bundled?.appOrigin === settings.APP_URL
    );
  return !policy.bundled && policy.pilot === settings.IAM_ORIGIN;
}

export async function signInOptions(db: DbOrTx) {
  const policy = (await activePolicy(db))?.policy;
  return {
    passwordLogin: policy?.mode === "migration" && !config().DISABLE_PASSWORD_LOGIN,
    sso: { enabled: configured(policy), name: config().OIDC_PROVIDER_NAME },
  };
}

// A missing revision, expired directory data or provider replacement can
// never silently grant the account's stored local permissions.
export async function staffAccess(db: DbOrTx, userId: string, localRole?: Role, sessionId?: string) {
  const access = await checkStaffAccess(db, userId, localRole, sessionId);
  return "refused" in access ? null : access;
}

type StaffAccess = { revision: string | null; role: Role | null; memberships: Membership[] | null };

/**
 * Like `staffAccess`, with the reason when there is none. `explain` asks IAM
 * about a person it signed out; the answer never gives access.
 */
export async function checkStaffAccess(
  db: DbOrTx,
  userId: string,
  localRole?: Role,
  sessionId?: string,
  explain = false,
): Promise<StaffAccess | { refused: AccessRefusal }> {
  const current = await activePolicy(db);
  if (!current) return { refused: "unknown" };
  if (current.policy.mode === "migration") return { revision: null, role: null, memberships: null };
  if (!configured(current.policy)) return { refused: "unknown" };
  const [link] = await db
    .select()
    .from(staffLinks)
    .where(and(eq(staffLinks.revision, current.id), eq(staffLinks.userId, userId)));
  if (!link) return { refused: "denied" };
  if (!link.validUntil) {
    if (config().IAM_NATIVE) {
      const { maxAgeSeconds } = current.policy;
      return { refused: explain ? await signedOutRefusal(link.subject, maxAgeSeconds) : "expired" };
    }
    // `revokeStaffAccess` takes the deadline and keeps the role. A person who
    // never signed in under this policy has neither.
    return { refused: link.directoryRole ? "denied" : "expired" };
  }
  if (!config().IAM_NATIVE && link.validUntil <= new Date()) return { refused: "expired" };
  if (current.policy.mode === "local")
    return {
      revision: current.id,
      role: link.superadmin && localRole === "admin" ? ("superadmin" as const) : null,
      memberships: null,
    };
  if (!link.directoryRole || !link.memberships) return { refused: "expired" };
  if (current.policy.native) {
    const refused = await nativeRefusal(db, link, sessionId, current.policy.maxAgeSeconds);
    if (refused) return { refused };
  }
  const active = link.memberships.length
    ? await db
        .select({ id: teams.id })
        .from(teams)
        .where(
          and(
            isNull(teams.archivedAt),
            inArray(
              teams.id,
              link.memberships.map((m) => m.teamId),
            ),
          ),
        )
    : [];
  const ids = new Set(active.map((row) => row.id));
  return {
    revision: current.id,
    role: link.directoryRole,
    memberships: link.memberships.filter((m) => ids.has(m.teamId)),
  };
}

function fromGroups(policy: Extract<StaffPolicy, { mode: "groups" }>, value: unknown) {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) return null;
  const groups = new Set(value);
  const roles = policy.roles.filter((rule) => groups.has(rule.group));
  const role = ROLES.findLast((r) => roles.some((rule) => rule.role === r));
  if (!role || (policy.native && (role === "admin" || role === "superadmin"))) return null;
  const memberships = new Map<string, Membership>();
  for (const { teamId, group, role } of policy.teams) {
    if (groups.has(group) && memberships.get(teamId)?.role !== "lead")
      memberships.set(teamId, { teamId, role });
  }
  return { role, memberships: [...memberships.values()] };
}

export async function revokeStaffAccess(tx: Tx, userId?: string) {
  const ended = await tx
    .delete(sessions)
    .where(userId ? eq(sessions.userId, userId) : undefined)
    .returning({ id: sessions.id });
  await tx
    .update(hubGrants)
    .set({ revokedAt: new Date() })
    .where(and(isNull(hubGrants.revokedAt), userId ? eq(hubGrants.userId, userId) : undefined));
  // Retain the last verified role to protect a superadmin account from
  // ordinary admins after deactivation. No access survives the expiry.
  await tx
    .update(staffLinks)
    .set({ validUntil: null, memberships: null, nativeRevision: null, nativeGroups: null })
    .where(userId ? eq(staffLinks.userId, userId) : undefined);
  return ended.length;
}

// An exact subject is the sole link. Never merge an invitation, a historical
// assignment, a disabled person or even a matching verified email.
async function provision(
  tx: Tx,
  revision: string,
  issuer: string,
  subject: string,
  claims: Record<string, unknown>,
  role: Role,
) {
  const profile = z
    .object({ name: z.string().trim().min(1).max(100), email: z.email().toLowerCase() })
    .safeParse(claims);
  if (!profile.success) return null;
  const [reserved] = await tx
    .select({ id: staffLinks.userId })
    .from(staffLinks)
    .innerJoin(staffPolicies, eq(staffPolicies.id, staffLinks.revision))
    .where(and(eq(staffLinks.subject, subject), sql`${staffPolicies.policy}->>'issuer' = ${issuer}`))
    .limit(1);
  const [collision] = await tx
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${profile.data.email}`)
    .limit(1);
  if (reserved || collision) return null;
  const [person] = await tx
    .insert(users)
    .values({ ...profile.data, role })
    .onConflictDoNothing()
    .returning({ id: users.id });
  if (!person) return null;
  await tx.insert(staffLinks).values({ userId: person.id, revision, subject });
  await recordSecurityEvent(tx, {
    action: "user.iam_provisioned",
    userId: person.id,
    actor: { kind: "system", id: null, label: "IAM" },
    changes: { role },
  });
  return person.id;
}

// Claims come only from the verified ID token. A fresh denial invalidates
// previous access immediately, including personal Hub grants.
export async function confirmStaffIdentity(
  tx: Tx,
  revision: string,
  claims: Record<string, unknown>,
  freshUserId?: string,
) {
  const [current] = await tx
    .select()
    .from(staffPolicies)
    .where(and(eq(staffPolicies.active, true), eq(staffPolicies.id, revision)))
    .for("share");
  const policy = current?.policy;
  if (
    !policy ||
    policy.mode === "migration" ||
    !configured(policy) ||
    claims.iss !== policy.issuer ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.exp !== "number" ||
    typeof claims.iat !== "number" ||
    claims.iat > Date.now() / 1000 + 30
  )
    return null;
  // Serialize first-time provisioning with a subject-only removal. There
  // is no user row to lock until the first sign-in transaction commits.
  if (config().IAM_NATIVE)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"iam-sub:" + claims.sub}))`);
  const [account] = await tx
    .select({ id: users.id, active: users.isActive, role: users.role, link: staffLinks })
    .from(staffLinks)
    .innerJoin(users, eq(users.id, staffLinks.userId))
    .where(and(eq(staffLinks.revision, revision), eq(staffLinks.subject, claims.sub)))
    .for("update", { of: users });
  if (freshUserId && freshUserId !== account?.id) return null;
  if (account && !account.active) {
    await recordSecurityEvent(tx, {
      action: "sign_in.blocked",
      userId: account.id,
      changes: { method: "sso", reason: "deactivated" },
    });
    return null;
  }
  const approved = config().IAM_NATIVE
    ? await approvedIdentity(claims, !!freshUserId, policy.maxAgeSeconds)
    : null;
  if (config().IAM_NATIVE && !approved) return null;
  const native = approved?.native ?? null;
  let rights = policy.mode === "groups" ? fromGroups(policy, native?.groups ?? claims[policy.claim]) : null;
  let userId = account?.id;
  const validUntil =
    approved?.validUntil ??
    new Date(
      Math.min(claims.exp, claims.iat + policy.maxAgeSeconds, Date.now() / 1000 + policy.maxAgeSeconds) *
        1000,
    );
  if (native) {
    if (account?.role === "admin" && (!native.mg_protected || !approved?.protected)) return null;
    if (account) {
      // Only a local administrative assignment can confer privileged access.
      if (account.role === "admin")
        rights = {
          role: account.link.superadmin ? "superadmin" : "admin",
          memberships: rights?.memberships ?? [],
        };
      if (
        account.link.nativeRevision &&
        (account.link.nativeRevision !== native.mg_rev ||
          !unchanged(account.link.nativeGroups, native.groups))
      )
        await revokeStaffAccess(tx, account.id);
    } else if (rights) {
      userId = (await provision(tx, revision, policy.issuer, native.sub, claims, rights.role)) ?? undefined;
    }
  }
  if (!userId) return null;
  const expiresAt = native ? new Date((native.auth_time + nativeSessionSeconds) * 1000) : validUntil;
  if ((policy.mode === "groups" && !rights) || !(validUntil > new Date()) || expiresAt <= new Date()) {
    await revokeStaffAccess(tx, userId);
    await recordSecurityEvent(tx, { action: "user.directory_denied", userId });
    return null;
  }
  await tx
    .update(staffLinks)
    .set({
      validUntil,
      directoryRole: rights?.role ?? null,
      memberships: rights?.memberships ?? null,
      nativeRevision: native?.mg_rev,
      nativeGroups: native?.groups,
    })
    .where(and(eq(staffLinks.revision, revision), eq(staffLinks.userId, userId)));
  return { userId, validUntil, expiresAt, native };
}
