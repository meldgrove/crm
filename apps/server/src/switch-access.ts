import { and, eq, type SQL } from "drizzle-orm";
import { configured, staffAccess } from "./auth/staff";
import { getDb } from "./db/client";
import { staffLinks, staffPolicies, users } from "./db/schema";

type Identity = { issuer: string; subject: string };

// Admission to a new sign-in, independent of sessions. A local assignment
// applies immediately. In groups mode only fresh verified claims count.
async function admission(where: SQL) {
  const [row] = await getDb()
    .select({ policy: staffPolicies.policy, link: staffLinks, role: users.role })
    .from(staffPolicies)
    .innerJoin(staffLinks, eq(staffLinks.revision, staffPolicies.id))
    .innerJoin(users, eq(users.id, staffLinks.userId))
    .where(and(eq(staffPolicies.active, true), eq(users.isActive, true), where));
  if (!row || row.policy.mode === "migration" || !configured(row.policy)) return null;
  const { policy, link } = row;
  let role = link.superadmin && row.role === "admin" ? "superadmin" : row.role;
  if (policy.mode === "groups") {
    const access = await staffAccess(getDb(), link.userId, row.role);
    if (!access?.role || access.revision !== link.revision) return null;
    role = access.role;
  }
  return { identity: { issuer: policy.issuer, subject: link.subject }, role };
}

export async function switchIdentity(userId: string): Promise<Identity | null> {
  return (await admission(eq(users.id, userId)))?.identity ?? null;
}

export async function switchAccess(identity: Identity): Promise<"superadmin" | "user" | null> {
  const result = await admission(eq(staffLinks.subject, identity.subject));
  if (!result || result.identity.issuer !== identity.issuer) return null;
  return result.role === "superadmin" ? "superadmin" : "user";
}
