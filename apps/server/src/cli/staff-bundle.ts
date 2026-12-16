import { isDeepStrictEqual } from "node:util";
import { eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { roleAtLeast, TEAM_ROLES, type Role } from "@crm/shared/roles";
import { accessStatus, zitadelId } from "../auth/native";
import { config } from "../config";
import type { Tx } from "../db/client";
import { staffLinks, type staffPolicies, teamMembers, teams, type Membership } from "../db/schema";
import { conflict } from "../http/errors";
import type { Mapping, StaffInventory } from "./staff";

type Revision = typeof staffPolicies.$inferSelect;

// Shared group rules make it possible to review the projected assignments
// before replacing anything. IAM never supplies an administrator role.
const ordinary = { viewer: "crm-viewers", member: "crm-staff", manager: "crm-managers" };
const teamGroup = ({ teamId, role }: Membership) => "crm-" + teamId + "-" + role;

function target(teamIds: string[]) {
  const { IAM_BUNDLED, OIDC_ISSUER, OIDC_CLIENT_ID, IAM_ORIGIN, APP_URL } = config();
  if (!IAM_BUNDLED) throw conflict("Use the settings from the bundled IAM installer.");
  return {
    issuer: OIDC_ISSUER!,
    clientId: OIDC_CLIENT_ID!,
    mode: "groups" as const,
    native: true as const,
    bundled: { iamOrigin: IAM_ORIGIN!, appOrigin: APP_URL },
    claim: "groups",
    maxAgeSeconds: 600,
    roles: (Object.keys(ordinary) as (keyof typeof ordinary)[]).map((role) => ({
      group: ordinary[role],
      role,
    })),
    teams: teamIds.flatMap((teamId) =>
      TEAM_ROLES.map((role) => ({ group: teamGroup({ teamId, role }), teamId, role })),
    ),
  };
}

async function approval(subject: string, role: Role, groups?: string[]) {
  const answer = await accessStatus(subject, undefined, 600);
  if (typeof answer === "string") throw conflict("Verify every subject and approve CRM access in IAM.");
  const { current } = answer;
  if (roleAtLeast(role, "admin") && !current.protected)
    throw conflict("Check protected recovery for each administrator in IAM.");
  if (groups && !isDeepStrictEqual(groups, current.groups))
    throw conflict("Match the CRM groups in IAM to the reviewed role and teams.");
  return current;
}

export async function bundleInventory(tx: Tx, current: Revision | undefined, people: StaffInventory) {
  const active = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(isNull(teams.archivedAt))
    .orderBy(teams.id);
  const ids = new Set(active.map((t) => t.id));
  const policy = target([...ids]);
  if (
    !current ||
    !people.length ||
    current.policy.mode === "migration" ||
    (current.policy.mode === "groups" &&
      (current.policy.native || current.policy.pilot || current.policy.bundled)) ||
    current.policy.issuer === policy.issuer
  )
    throw conflict("Use an external OIDC installation and a distinct bundled issuer.");
  const local = current.policy.mode === "local";
  const links = await tx.select().from(staffLinks).where(eq(staffLinks.revision, current.id));
  const byId = new Map(links.map((l) => [l.userId, l]));
  const members = Object.groupBy(
    await tx.select().from(teamMembers).orderBy(teamMembers.teamId),
    (m) => m.userId,
  );
  return {
    source: { revision: current.id, policy: current.policy },
    target: policy,
    people: people.map(({ id, active, role: localRole, localSuperadmin }) => {
      const link = byId.get(id);
      // A stale local admin flag is not an entitlement under a group policy.
      const role = local
        ? localSuperadmin && localRole === "admin"
          ? "superadmin"
          : localRole
        : link?.directoryRole;
      const memberships = local ? (members[id] ?? []) : link?.memberships;
      const assigned = active && link && memberships && role ? role : null;
      const groups: string[] = [];
      if (assigned && memberships) {
        for (const m of memberships) if (ids.has(m.teamId)) groups.push(teamGroup(m));
        if (assigned === "admin" || assigned === "superadmin") {
          // The sign-in path applies team rules only with an ordinary group.
          if (groups.length) groups.push(ordinary.member);
        } else groups.push(ordinary[assigned]);
      }
      return {
        id,
        from: link?.subject ?? null,
        active,
        localRole,
        role: assigned,
        groups: groups.sort(),
        to: null,
        reviewed: false,
      };
    }),
  };
}

type Draft = Awaited<ReturnType<typeof bundleInventory>>;
const review = z.strictObject({
  source: z.unknown(),
  target: z.unknown(),
  people: z.array(z.looseObject({ reviewed: z.literal(true), to: zitadelId.nullable() })),
});

type Plan = {
  input: Mapping;
  roles: Map<string, Role>;
  approvals: Awaited<ReturnType<typeof approval>>[];
};

export async function bundlePlan(draft: Draft, body: unknown): Promise<Plan> {
  const parsed = review.safeParse(body);
  if (!parsed.success) throw conflict("Review every account and supply numeric subjects or null.");
  const { data } = parsed;
  if (
    !isDeepStrictEqual(draft, {
      ...data,
      people: data.people.map((p) => ({ ...p, reviewed: false, to: null })),
    })
  )
    throw conflict("Repeat the inventory. Check the source, target, roles and teams.");
  const input: Mapping = { policy: draft.target, links: [], unassigned: [] };
  const roles = new Map<string, Role>();
  const approvals: Plan["approvals"] = [];
  for (const [index, person] of draft.people.entries()) {
    const subject = data.people[index]!.to;
    if (subject === null) {
      input.unassigned.push(person.id);
      continue;
    }
    if (!person.role) throw conflict("Leave disabled, unlinked or unverified accounts unassigned.");
    approvals.push(await approval(subject, person.role, person.groups));
    const superadmin = person.role === "superadmin";
    roles.set(person.id, superadmin ? "admin" : person.role);
    input.links.push({ userId: person.id, subject, superadmin });
  }
  if (!input.links.some((link) => link.superadmin)) throw conflict("Keep an active, verified superadmin.");
  return { input, roles, approvals };
}

const first = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z.email().toLowerCase(),
  subject: zitadelId,
});

export async function bundleFirst(body: unknown): Promise<Plan> {
  const policy = target([]);
  const parsed = first.safeParse(body);
  if (!parsed.success) throw conflict("Supply the name, email and numeric subject of the first superadmin.");
  const bootstrap = { ...parsed.data, superadmin: true };
  return {
    input: { policy, bootstrap, links: [], unassigned: [] },
    roles: new Map(),
    approvals: [await approval(bootstrap.subject, "superadmin")],
  };
}

export async function lockCopy(tx: Tx) {
  // This guard cannot prove it is a copy. It can refuse an active database.
  const clients = await tx.execute(sql`
    select 1 from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()
      and (backend_type = 'client backend' or backend_type is null) limit 1
  `);
  if (clients.rows.length) throw conflict("Use an offline copy and close other database clients.");
  await tx.execute(
    sql`lock table staff_links, teams, team_members, switcher_pairs in share row exclusive mode`,
  );
}
