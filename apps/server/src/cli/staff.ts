import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { ROLES, TEAM_ROLES } from "@crm/shared/roles";
import { zitadelId } from "../auth/native";
import { configured, revokeStaffAccess } from "../auth/staff";
import { config } from "../config";
import { audit } from "../core/audit";
import { sha256 } from "../core/crypto";
import type { Tx } from "../db/client";
import {
  accounts,
  hubRequests,
  invitations,
  staffLinks,
  staffPolicies,
  switcherPairs,
  teams,
  users,
  verifications,
} from "../db/schema";
import { conflict } from "../http/errors";
import { UsageError, type CliIo } from "./io";
import { contextOf, json } from "./settings";
import { bundleFirst, bundleInventory, bundlePlan, lockCopy } from "./staff-bundle";

const id = z.uuid().toLowerCase();
const subject = z.string().regex(/^[\x21-\x7e]{1,255}$/);
const group = z.string().min(1).max(512);
const provider = { issuer: z.url(), clientId: z.string().min(1), maxAgeSeconds: z.int().min(60).max(3600) };
const mapping = z.strictObject({
  policy: z
    .discriminatedUnion("mode", [
      z.strictObject({ ...provider, mode: z.literal("local") }),
      z.strictObject({
        ...provider,
        mode: z.literal("groups"),
        native: z.literal(true).optional(),
        pilot: z.url().optional(),
        claim: z.string().min(1),
        roles: z.array(z.strictObject({ group, role: z.enum(ROLES) })).min(1),
        teams: z.array(z.strictObject({ group, teamId: id, role: z.enum(TEAM_ROLES) })),
      }),
    ])
    .transform((policy) => {
      const { IAM_BUNDLED, IAM_ORIGIN, APP_URL } = config();
      if (!IAM_BUNDLED || policy.mode !== "groups") return policy;
      return { ...policy, bundled: { iamOrigin: IAM_ORIGIN!, appOrigin: APP_URL } };
    }),
  bootstrap: z
    .strictObject({
      name: z.string().trim().min(1).max(100),
      email: z.email().toLowerCase(),
      subject,
      superadmin: z.boolean().optional(),
    })
    .optional(),
  links: z.array(z.strictObject({ userId: id, subject, superadmin: z.boolean().optional() })),
  unassigned: z.array(id).default([]),
});
export type Mapping = z.infer<typeof mapping>;
export type StaffInventory = Awaited<ReturnType<typeof inventory>>["people"];

async function inventory(tx: Tx) {
  const people = await tx
    .select({
      id: users.id,
      role: users.role,
      active: users.isActive,
      ...(config().IAM_NATIVE
        ? {
            subject: sql<string | null>`(
        select l.subject from staff_links l join staff_policies p on p.id = l.revision
        where p.active and l.user_id = "users"."id"
      )`,
          }
        : {}),
      localSuperadmin: sql<boolean>`exists (
        select 1 from staff_links l join staff_policies p on p.id = l.revision
        where p.active and l.user_id = "users"."id" and l.superadmin
      )`,
    })
    .from(users)
    .orderBy(users.id);
  const [counts] = (
    await tx.execute(sql`
    select (select count(*) from team_members where role = 'lead') as "teamLeads",
      (select count(*) from object_grants) as shares,
      (select count(*) from api_keys where revoked_at is null) as "integrationKeys",
      (select count(*) from invitations where accepted_at is null and revoked_at is null) as "openInvitations",
      (select count(*) from hub_grants where revoked_at is null) as "personalGrants",
      (select count(*) from contacts where owner_id is not null) as "ownedContacts"`)
  ).rows;
  return { people, counts };
}

async function validate(tx: Tx, input: Mapping, people: StaffInventory) {
  const { bootstrap, policy, links, unassigned } = input;
  if (!configured(policy)) throw conflict("The issuer and client must match the configured provider.");
  if (
    config().IAM_BUNDLED &&
    [...links, ...(bootstrap ? [bootstrap] : [])].some((entry) => !zitadelId.safeParse(entry.subject).success)
  )
    throw conflict("Bundled IAM requires numeric ZITADEL subjects.");
  if (Boolean(bootstrap) !== (people.length === 0))
    throw conflict("Bootstrap is required and allowed only on an empty installation.");
  const byId = new Map(people.map((person) => [person.id, person]));
  const ids = new Set([...links.map((link) => link.userId), ...unassigned]);
  if (ids.size !== links.length + unassigned.length || [...ids].some((id) => !byId.has(id)))
    throw conflict("Unknown or duplicate CRM account.");
  if (people.some((person) => person.active && !ids.has(person.id)))
    throw conflict("Map or explicitly leave unassigned every active account.");
  if (
    !bootstrap &&
    !links.some(
      (link) =>
        byId.get(link.userId)?.active &&
        ((policy.mode === "groups" && !policy.native) || byId.get(link.userId)?.role === "admin"),
    )
  )
    throw conflict("Map at least one active administrator.");
  if (links.some((link) => link.superadmin && byId.get(link.userId)?.role !== "admin"))
    throw conflict("Only an existing administrator can be designated as a local superadmin.");
  if (policy.mode === "groups") {
    if (!policy.native && (bootstrap?.superadmin || links.some((link) => link.superadmin)))
      throw conflict("Use a dedicated superadmin group in groups mode.");
    const privileged = policy.roles.some((rule) => rule.role === "admin" || rule.role === "superadmin");
    if (policy.native && (privileged || policy.claim !== "groups" || policy.maxAgeSeconds > 600))
      throw conflict(
        "Native IAM requires the groups claim, ordinary roles only and a maximum age of 600 seconds.",
      );
    if (!policy.native && !privileged) throw conflict("Map an administrator group.");
    const available = await tx.select({ id: teams.id }).from(teams).where(isNull(teams.archivedAt));
    if (policy.teams.some((rule) => !available.some((team) => team.id === rule.teamId)))
      throw conflict("A team does not exist or is archived.");
  }
  // Subjects are unique inside an issuer. Legacy accounts have no issuer,
  // so only reviewed mappings may reserve a subject for this provider.
  const prior = await tx
    .select({ subject: staffLinks.subject, userId: staffLinks.userId })
    .from(staffLinks)
    .innerJoin(staffPolicies, eq(staffPolicies.id, staffLinks.revision))
    .where(sql`${staffPolicies.policy}->>'issuer' = ${policy.issuer}`);
  const assigned = new Map(links.map((link) => [link.subject, link.userId]));
  if (
    assigned.size !== links.length ||
    prior.some((p) => assigned.has(p.subject) && assigned.get(p.subject) !== p.userId)
  )
    throw conflict("A provider subject is already assigned to another CRM account.");
}

async function invalidate(tx: Tx) {
  // Finish or remove outstanding consent requests before sweeping grants.
  await tx.delete(hubRequests);
  await revokeStaffAccess(tx);
  await tx.delete(verifications);
  await tx
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
  await tx
    .update(accounts)
    .set({ accessToken: null, refreshToken: null, idToken: null })
    .where(eq(accounts.providerId, "oidc"));
}

const usage =
  "cli staff status | plan | apply --review HASH | rollback --revision UUID | bundle-inventory | bundle[-first] [--review HASH]";

export async function staffCommand(args: string[], io: CliIo) {
  const [command, option, value] = args;
  const bundle = command === "bundle" || command === "bundle-first";
  if (!(
    (args.length === 1 &&
      (command === "status" || command === "plan" || bundle || command === "bundle-inventory")) ||
    (args.length === 3 &&
      (((command === "apply" || bundle) && option === "--review" && /^[a-f0-9]{64}$/.test(value!)) ||
        (command === "rollback" && option === "--revision" && id.safeParse(value).success)))
  ))
    throw new UsageError("Choose a staff operation.", usage);
  const ctx = contextOf("cli staff " + command);
  let input: Mapping | undefined;
  let bundleInput: unknown;
  if (command === "plan" || command === "apply" || bundle) {
    const body = await io.readStdin();
    try {
      if (bundle) bundleInput = JSON.parse(body);
      else input = mapping.parse(JSON.parse(body));
    } catch {
      throw new UsageError("Invalid staff mapping. Check the policy and each user ID and subject.", usage);
    }
  }
  const result = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.setup'))`);
    const [current] = await tx
      .select()
      .from(staffPolicies)
      .where(eq(staffPolicies.active, true))
      .for("update");
    if (command === "bundle" && value) await lockCopy(tx);
    if (command === "apply" || command === "rollback" || (bundle && value))
      await tx.execute(sql`lock table users in exclusive mode`);
    const { people, counts } = await inventory(tx);
    if (command === "status")
      return { revision: current?.id ?? null, mode: current?.policy.mode ?? "locked", people, counts };
    if (command === "bundle-inventory") return bundleInventory(tx, current, people);
    if (command === "bundle-first" && (people.length || current))
      throw conflict("First enrollment requires an empty CRM.");
    if (
      command !== "bundle" &&
      config().IAM_NATIVE &&
      people.length &&
      (current?.policy.mode !== "groups" || !current.policy.native)
    )
      throw conflict("Native IAM requires a fresh installation.");
    if (
      command !== "bundle" &&
      current &&
      (config().IAM_ZITADEL_TOKEN ||
        (current.policy.mode === "groups" && (current.policy.pilot || current.policy.bundled))) &&
      !configured(current.policy)
    )
      throw conflict("Keep the original ZITADEL and IAM origins and client.");
    let next;
    if (command === "rollback") {
      if (!current?.previousId || current.id !== value) throw conflict("No matching policy to roll back.");
      const [previous] = await tx
        .select()
        .from(staffPolicies)
        .where(eq(staffPolicies.id, current.previousId));
      if (
        !previous ||
        (previous.policy.mode === "migration" ? config().IAM_NATIVE : !configured(previous.policy))
      )
        throw conflict("Restore the former provider configuration before rollback.");
      await tx.update(staffPolicies).set({ active: false }).where(eq(staffPolicies.id, current.id));
      await tx.update(staffPolicies).set({ active: true }).where(eq(staffPolicies.id, previous.id));
      next = previous;
    } else {
      const plan =
        command === "bundle"
          ? await bundlePlan(await bundleInventory(tx, current, people), bundleInput)
          : command === "bundle-first"
            ? await bundleFirst(bundleInput)
            : undefined;
      if (plan) input = plan.input;
      if (!input) throw new UsageError("Supply the reviewed mapping.", usage);
      const projected = plan
        ? people.map((person) => ({ ...person, role: plan.roles.get(person.id) ?? person.role }))
        : people;
      await validate(tx, input, projected);
      const review = sha256(
        JSON.stringify({
          revision: current?.id ?? null,
          people,
          counts,
          input,
          bundleInput,
          approvals: plan?.approvals,
        }),
      );
      if (command === "plan" || (bundle && !value))
        return {
          review,
          ...(plan && { target: input.policy, first: input.bootstrap?.subject }),
          mode: input.policy.mode,
          linked: input.links.length + (input.bootstrap ? 1 : 0),
          localSuperadmins:
            input.links.filter((link) => link.superadmin).length + (input.bootstrap?.superadmin ? 1 : 0),
          unassigned: input.unassigned,
          counts,
        };
      if (value !== review) throw conflict("The mapping or accounts changed. Review a new plan.");
      if (command === "bundle") {
        await tx.delete(switcherPairs);
        // The verified role replaces any dormant local administrator role.
        for (const [userId, role] of plan!.roles)
          await tx.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, userId));
      }
      if (current)
        await tx.update(staffPolicies).set({ active: false }).where(eq(staffPolicies.id, current.id));
      const [created] = await tx
        .insert(staffPolicies)
        .values({ previousId: command === "bundle" ? null : current?.id, policy: input.policy })
        .returning();
      next = created!;
      const links = [...input.links];
      if (input.bootstrap) {
        const { name, email, subject, superadmin } = input.bootstrap;
        const [user] = await tx
          .insert(users)
          .values({ name, email, role: "admin" })
          .returning({ id: users.id });
        links.push({ userId: user!.id, subject, superadmin });
      }
      await tx.insert(staffLinks).values(links.map((link) => ({ ...link, revision: created!.id })));
    }
    await invalidate(tx);
    await audit(tx, ctx, {
      category: "security",
      action: "staff." + command,
      entityType: "staff_policy",
      entityId: next.id,
      changes: { previous: current?.id ?? null, mode: next.policy.mode, ...(bundle && { review: value }) },
    });
    return { revision: next.id, mode: next.policy.mode };
  });
  io.out(json(result));
  return 0;
}
