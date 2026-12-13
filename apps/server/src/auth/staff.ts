import { and, eq, gt, inArray, isNull } from "drizzle-orm";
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
  return row;
}

export function configured(policy: StaffPolicy | undefined) {
  return (
    !!policy &&
    policy.mode !== "migration" &&
    config().oidcEnabled &&
    policy.issuer === config().OIDC_ISSUER &&
    policy.clientId === config().OIDC_CLIENT_ID
  );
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
export async function staffAccess(db: DbOrTx, userId: string, localRole?: Role) {
  const current = await activePolicy(db);
  if (!current) return null;
  if (current.policy.mode === "migration") return { revision: null, role: null, memberships: null };
  if (!configured(current.policy)) return null;
  const [link] = await db
    .select()
    .from(staffLinks)
    .where(
      and(
        eq(staffLinks.revision, current.id),
        eq(staffLinks.userId, userId),
        gt(staffLinks.validUntil, new Date()),
      ),
    );
  if (!link) return null;
  if (current.policy.mode === "local")
    return {
      revision: current.id,
      role: link.superadmin && localRole === "admin" ? ("superadmin" as const) : null,
      memberships: null,
    };
  if (!link.directoryRole || !link.memberships) return null;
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
  if (!role) return null;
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
    .set({ validUntil: null, memberships: null })
    .where(userId ? eq(staffLinks.userId, userId) : undefined);
  return ended.length;
}

// Claims come only from the verified ID token. A fresh denial invalidates
// previous access immediately, including personal Hub grants.
export async function confirmStaffIdentity(tx: Tx, revision: string, claims: Record<string, unknown>) {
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
  const [account] = await tx
    .select({ id: users.id, active: users.isActive })
    .from(staffLinks)
    .innerJoin(users, eq(users.id, staffLinks.userId))
    .where(and(eq(staffLinks.revision, revision), eq(staffLinks.subject, claims.sub)))
    .for("update", { of: users });
  if (!account) return null;
  if (!account.active) {
    await recordSecurityEvent(tx, {
      action: "sign_in.blocked",
      userId: account.id,
      changes: { method: "sso", reason: "deactivated" },
    });
    return null;
  }
  const rights = policy.mode === "groups" ? fromGroups(policy, claims[policy.claim]) : null;
  const validUntil = new Date(
    Math.min(claims.exp, claims.iat + policy.maxAgeSeconds, Date.now() / 1000 + policy.maxAgeSeconds) * 1000,
  );
  if ((policy.mode === "groups" && !rights) || !(validUntil > new Date())) {
    await revokeStaffAccess(tx, account.id);
    await recordSecurityEvent(tx, { action: "user.directory_denied", userId: account.id });
    return null;
  }
  await tx
    .update(staffLinks)
    .set({ validUntil, directoryRole: rights?.role ?? null, memberships: rights?.memberships ?? null })
    .where(and(eq(staffLinks.revision, revision), eq(staffLinks.userId, account.id)));
  return { userId: account.id, validUntil };
}
