import { activePolicy, configured, revokeStaffAccess, signInOptions } from "../../auth/staff";
import { and, asc, count, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import {
  INVITATION_TTL_DAYS,
  type InvitationResult,
  type InviteUser,
  type Onboarding,
  type MembershipInput,
  type UpdateUser,
  type User,
  type UserList,
  type UserListQuery,
  type UserStatus,
} from "@crm/shared/api/users";
import { roleAtLeast, type TeamRole } from "@crm/shared/roles";
import type { DbOrTx, Tx } from "../../db/client";
import {
  staffPolicies,
  staffLinks,
  invitations,
  sessions,
  teamMembers,
  teams,
  twoFactors,
  users,
} from "../../db/schema";
import { audit } from "../../core/audit";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { randomToken, sha256 } from "../../core/crypto";
import { getSettings } from "../../core/settings";
import { forgetTrustedBrowsers } from "../../auth/trusted-browsers";
import { conflict, fieldError, forbidden, notFound, validationError } from "../../http/errors";
import { queueMessage } from "../../email/outbox";
import { renderSystemMail } from "../../email/system-mail";
import { config } from "../../config";

const DAY_MS = 86_400_000;

/** An ISO string for a timestamp from the driver (Date or text), or null. */
export function iso(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** `%` and `_` match literally in ILIKE patterns. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * `"users"."id"` for correlated subqueries: drizzle leaves column names
 * unqualified in single-table selects, which would bind to the subquery's table.
 */
export const USER_ID = sql.raw(`"users"."id"`);

const openInvitationWhere = sql`i.user_id = ${USER_ID} and i.accepted_at is null and i.revoked_at is null`;

// Only the operator's active mapping or the last verified superadmin
// group assignment can designate a superadmin. Protect the account even
// after group data expires. This expression never grants access.
export const managedRole = sql<User["role"]>`case when exists (
    select 1 from staff_links l join staff_policies p on p.id = l.revision
    where p.active and l.user_id = ${USER_ID} and (l.superadmin or l.directory_role='superadmin')
  ) then 'superadmin'::user_role else ${users.role} end`;

export async function requireManagedAccount(tx: Tx, ctx: ServiceContext, id: string) {
  const [account] = await tx
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      managedRole,
      isActive: users.isActive,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(eq(users.id, id))
    .for("update");
  if (!account) throw notFound();
  if (account.managedRole === "superadmin" && ctx.principal.role !== "superadmin")
    throw forbidden("Only superadmins can manage a superadmin account");
  return account;
}

const userColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: managedRole,
  isActive: users.isActive,
  twoFactorEnabled: users.twoFactorEnabled,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
  hasPassword: sql<boolean>`exists(select 1 from accounts a where a.user_id = ${USER_ID} and a.provider_id = 'credential' and a.password is not null)`,
  hasSso: sql<boolean>`exists(select 1 from staff_links l join staff_policies p on p.id = l.revision where p.active and l.user_id = ${USER_ID})
    or exists(select 1 from accounts a join staff_policies p on p.active and p.policy->>'mode' = 'migration'
        where a.user_id = ${USER_ID} and a.provider_id <> 'credential')`,
  passkeyCount: sql<number>`(select count(*)::int from passkeys p where p.user_id = ${USER_ID})`,
  activeSessions: sql<number>`(select count(*)::int from sessions s where s.user_id = ${USER_ID} and s.expires_at > now())`,
  invitationSentAt: sql<unknown>`(select i.created_at from invitations i where ${openInvitationWhere} order by i.created_at desc limit 1)`,
  invitationExpiresAt: sql<unknown>`(select i.expires_at from invitations i where ${openInvitationWhere} order by i.created_at desc limit 1)`,
};

/** Active, never signed in, with an open invitation. */
const invitedWhere = sql`${users.isActive} and ${users.lastLoginAt} is null and exists(select 1 from invitations i where ${openInvitationWhere})`;

function statusWhere(status: UserStatus): SQL {
  switch (status) {
    case "inactive":
      return sql`not ${users.isActive}`;
    case "invited":
      return invitedWhere;
    case "active":
      return sql`${users.isActive} and not (${invitedWhere})`;
  }
}

type UserRow = {
  id: string;
  name: string;
  email: string;
  role: User["role"];
  isActive: boolean;
  twoFactorEnabled: boolean | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  hasPassword: boolean;
  hasSso: boolean;
  passkeyCount: number;
  activeSessions: number;
  invitationSentAt: unknown;
  invitationExpiresAt: unknown;
};

async function toUsers(db: DbOrTx, rows: UserRow[]): Promise<User[]> {
  if (rows.length === 0) return [];
  const memberships = await db
    .select({
      userId: teamMembers.userId,
      id: teams.id,
      name: teams.name,
      role: teamMembers.role,
      archivedAt: teams.archivedAt,
    })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(
      inArray(
        teamMembers.userId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(teams.name));
  const now = Date.now();
  return rows.map((row) => {
    const sentAt = iso(row.invitationSentAt);
    const expiresAt = iso(row.invitationExpiresAt);
    const invitation =
      sentAt && expiresAt ? { sentAt, expiresAt, expired: new Date(expiresAt).getTime() <= now } : null;
    const status: UserStatus = !row.isActive
      ? "inactive"
      : !row.lastLoginAt && invitation
        ? "invited"
        : "active";
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      isActive: row.isActive,
      status,
      teams: memberships
        .filter((membership) => membership.userId === row.id)
        .map((membership) => ({
          id: membership.id,
          name: membership.name,
          role: membership.role,
          archived: membership.archivedAt !== null,
        })),
      lastLoginAt: iso(row.lastLoginAt),
      createdAt: iso(row.createdAt)!,
      twoFactorEnabled: Boolean(row.twoFactorEnabled),
      hasPassword: Boolean(row.hasPassword),
      hasSso: Boolean(row.hasSso),
      passkeyCount: Number(row.passkeyCount),
      activeSessions: Number(row.activeSessions),
      invitation,
    };
  });
}

export async function listUsers(ctx: ServiceContext, query: UserListQuery): Promise<UserList> {
  requireAdmin(ctx);
  const conditions: SQL[] = [];
  if (query.q) {
    const pattern = likePattern(query.q);
    conditions.push(or(sql`${users.name} ilike ${pattern}`, sql`${users.email} ilike ${pattern}`)!);
  }
  if (query.role) conditions.push(eq(managedRole, query.role));
  if (query.status) conditions.push(statusWhere(query.status));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [total] = await ctx.db.select({ count: count() }).from(users).where(where);
  const rows = await ctx.db
    .select(userColumns)
    .from(users)
    .where(where)
    .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: await toUsers(ctx.db, rows),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

async function loadUser(db: DbOrTx, id: string): Promise<User> {
  const rows = await db.select(userColumns).from(users).where(eq(users.id, id));
  const [user] = await toUsers(db, rows);
  if (!user) throw notFound();
  return user;
}

export async function getUser(ctx: ServiceContext, id: string): Promise<User> {
  requireAdmin(ctx);
  return loadUser(ctx.db, id);
}

/* ------------------------------------------------------------------ */
/* Invitations                                                         */
/* ------------------------------------------------------------------ */

export function invitationUrl(token: string): string {
  return `${config().APP_URL}/invite/${token}`;
}

/** Revokes the person's open invitations and creates a new one. Returns the token (shown once). */
async function createInvitation(tx: Tx, userId: string, createdBy: string | null) {
  await tx
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(invitations.userId, userId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)),
    );
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * DAY_MS);
  await tx.insert(invitations).values({ userId, tokenHash: sha256(token), expiresAt, createdBy });
  return { token, expiresAt };
}

const INVITATION_TEXT = {
  en: {
    subject: (org: string) => `You're invited to ${org}`,
    hello: (name: string) => `Hello ${name},`,
    invited: (inviter: string, org: string) =>
      `${inviter} invited you to the CRM of ${org}. Choose a password to activate your account.`,
    ssoLinked: (provider: string) => `Your account is linked. Sign in with ${provider}.`,
    ssoOnly: (provider: string) =>
      `Ask your administrator to link your ${provider} account before signing in. The invitation alone does not grant access.`,
    login: "Sign in",
    action: "Accept invitation",
    footer: `The link expires in ${INVITATION_TTL_DAYS} days. If you didn't expect this invitation, ignore this email.`,
  },
  de: {
    subject: (org: string) => `Einladung zu ${org}`,
    hello: (name: string) => `Hallo ${name},`,
    invited: (inviter: string, org: string) =>
      `${inviter} hat dich in das CRM von ${org} eingeladen. Wähle ein Passwort, um dein Konto zu aktivieren.`,
    ssoLinked: (provider: string) => `Dein Konto ist verknüpft. Melde dich über ${provider} an.`,
    ssoOnly: (provider: string) =>
      `Die Administration muss dein Konto bei ${provider} vor der Anmeldung verknüpfen. Die Einladung allein gewährt keinen Zugriff.`,
    login: "Anmelden",
    action: "Einladung annehmen",
    footer: `Der Link ist ${INVITATION_TTL_DAYS} Tage gültig. Falls du keine Einladung erwartet hast, ignoriere diese E-Mail.`,
  },
} as const;

async function queueInvitationEmail(
  tx: Tx,
  person: { id: string; name: string; email: string },
  token: string,
  inviter: string,
) {
  const org = await getSettings(tx);
  const text = INVITATION_TEXT[org.defaultLocale];
  const login = await signInOptions(tx);
  const [linked] = login.sso.enabled
    ? await tx
        .select({ id: staffLinks.userId })
        .from(staffLinks)
        .innerJoin(staffPolicies, eq(staffPolicies.id, staffLinks.revision))
        .where(and(eq(staffLinks.userId, person.id), eq(staffPolicies.active, true)))
    : [];
  const paragraphs = [
    text.hello(person.name),
    login.passwordLogin
      ? text.invited(inviter, org.organizationName)
      : linked
        ? text.ssoLinked(login.sso.name)
        : text.ssoOnly(login.sso.name),
  ];
  const mail = renderSystemMail({
    heading: text.subject(org.organizationName),
    paragraphs,
    action: login.passwordLogin
      ? { label: text.action, url: invitationUrl(token) }
      : { label: text.login, url: config().APP_URL + "/login" },
    footer: login.passwordLogin ? text.footer : undefined,
    organizationName: org.organizationName,
    brandColor: org.brandColor,
  });
  await queueMessage(tx, {
    kind: "invitation",
    to: { email: person.email, name: person.name },
    subject: text.subject(org.organizationName),
    ...mail,
  });
}

/* ------------------------------------------------------------------ */
/* Team memberships                                                    */
/* ------------------------------------------------------------------ */

/** Membership audit entries: one per team, about one person. */
export async function auditMembership(
  tx: Tx,
  ctx: ServiceContext,
  action: "team.member_added" | "team.member_removed" | "team.member_role_changed",
  team: { id: string; name: string },
  person: { id: string; name: string },
  changes: Record<string, unknown>,
) {
  await audit(tx, ctx, {
    category: "security",
    action,
    entityType: "team",
    entityId: team.id,
    subjectUserId: person.id,
    changes: { team: team.name, user: person.name, ...changes },
  });
}

function teamRoleOf(input: MembershipInput): TeamRole {
  return input.lead ? "lead" : "member";
}

/**
 * Sets the person's memberships in active teams to exactly `wanted`.
 * Memberships in archived teams stay as they are.
 */
async function syncMemberships(
  tx: Tx,
  ctx: ServiceContext,
  person: { id: string; name: string },
  wanted: MembershipInput[],
) {
  const byTeam = new Map(wanted.map((membership) => [membership.id, membership]));
  const ids = [...byTeam.keys()];
  const found = ids.length
    ? await tx
        .select({ id: teams.id, name: teams.name, archivedAt: teams.archivedAt })
        .from(teams)
        .where(inArray(teams.id, ids))
    : [];
  const usable = new Map(found.filter((team) => !team.archivedAt).map((team) => [team.id, team]));
  if (usable.size !== ids.length) {
    throw validationError({ teams: ["Choose active teams only"] }, "Choose active teams only");
  }
  const current = await tx
    .select({ teamId: teamMembers.teamId, role: teamMembers.role, name: teams.name })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, person.id), isNull(teams.archivedAt)));
  const currentByTeam = new Map(current.map((membership) => [membership.teamId, membership]));

  for (const [teamId, membership] of byTeam) {
    const team = usable.get(teamId)!;
    const role = teamRoleOf(membership);
    const existing = currentByTeam.get(teamId);
    if (!existing) {
      await tx.insert(teamMembers).values({ userId: person.id, teamId, role });
      await auditMembership(tx, ctx, "team.member_added", team, person, { role });
    } else if (existing.role !== role) {
      await tx
        .update(teamMembers)
        .set({ role })
        .where(and(eq(teamMembers.userId, person.id), eq(teamMembers.teamId, teamId)));
      await auditMembership(tx, ctx, "team.member_role_changed", team, person, {
        role: [existing.role, role],
      });
    }
  }
  for (const existing of current) {
    if (byTeam.has(existing.teamId)) continue;
    await tx
      .delete(teamMembers)
      .where(and(eq(teamMembers.userId, person.id), eq(teamMembers.teamId, existing.teamId)));
    await auditMembership(
      tx,
      ctx,
      "team.member_removed",
      { id: existing.teamId, name: existing.name },
      person,
      {
        role: existing.role,
      },
    );
  }
}

/* ------------------------------------------------------------------ */
/* Invite, update, resend, revoke                                      */
/* ------------------------------------------------------------------ */

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } } | null)?.cause;
  return (error as { code?: string } | null)?.code === "23505" || cause?.code === "23505";
}

export async function onboarding(ctx: ServiceContext): Promise<Onboarding> {
  const admin = requireAdmin(ctx);
  const current = await activePolicy(ctx.db);
  const policy = current?.policy;
  const provider =
    current && policy && policy.mode !== "migration" && !config().IAM_NATIVE && configured(policy)
      ? { revision: current.id, issuer: policy.issuer, clientId: policy.clientId }
      : null;
  const [progress] = (
    await ctx.db.execute<Omit<Onboarding, "provider">>(sql`select
    exists(select 1 from settings where key='organizationName') as branding,
    (exists(select 1 from email_accounts where is_active and is_default and team_id is null)
      or exists(select 1 from settings where key='systemEmail' and value->>'smtpUrlEncrypted' is not null)) as email,
    exists(select 1 from teams where archived_at is null) as teams,
    exists(select 1 from users u where u.id <> ${admin.id} and u.is_active and
       (exists(select 1 from staff_links l join staff_policies p on p.id=l.revision where p.active and l.user_id=u.id)
       or (u.last_login_at is not null and exists(select 1 from staff_policies where active and policy->>'mode'='migration')))) as staff,
    (exists(select 1 from import_runs where status='completed' and created_count+updated_count+unchanged_count>0)
      or exists(select 1 from hubspot_runs where stage='completed' and created+matched>0)) as imports`)
  ).rows;
  return { ...progress!, provider };
}

// Serialize with policy replacement and other invitations before checking
// historical assignments. Never change an existing person's identity here.
async function reviewIdentity(tx: Tx, identity: NonNullable<InviteUser["identity"]>) {
  const [current] = await tx.select().from(staffPolicies).where(eq(staffPolicies.active, true)).for("update");
  if (
    config().IAM_NATIVE ||
    !current ||
    current.id !== identity.revision ||
    current.policy.mode === "migration" ||
    !configured(current.policy)
  )
    throw conflict("Check the current external sign-in provider and try again.");
  const [taken] = await tx
    .select({ id: staffLinks.userId })
    .from(staffLinks)
    .innerJoin(staffPolicies, eq(staffLinks.revision, staffPolicies.id))
    .where(
      and(
        eq(staffLinks.subject, identity.subject),
        sql`${staffPolicies.policy}->>'issuer' = ${current.policy.issuer}`,
      ),
    )
    .limit(1);
  if (taken) throw fieldError("identity", "This provider ID is already assigned.");
}

export async function inviteUser(ctx: ServiceContext, input: InviteUser): Promise<InvitationResult> {
  const admin = requireAdmin(ctx);
  if (input.role === "superadmin") throw forbidden("Use the reviewed staff mapping for superadmins");
  const email = input.email.trim().toLowerCase();
  try {
    const result = await ctx.db.transaction(async (tx) => {
      if (input.identity) await reviewIdentity(tx, input.identity);
      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);
      if (existing) throw fieldError("email", "Someone with this email address already has an account");
      const [created] = await tx
        .insert(users)
        .values({ name: input.name.trim(), email, role: input.role, emailVerified: false })
        .returning({ id: users.id, name: users.name });
      const person = created!;
      if (input.identity) await tx.insert(staffLinks).values({ ...input.identity, userId: person.id });
      await audit(tx, ctx, {
        category: "security",
        action: "user.invited",
        entityType: "user",
        entityId: person.id,
        subjectUserId: person.id,
        changes: {
          name: person.name,
          email,
          role: input.role,
          ...(input.identity && { linkedRevision: input.identity.revision }),
        },
      });
      await syncMemberships(tx, ctx, person, input.teams ?? []);
      const { token, expiresAt } = await createInvitation(tx, person.id, admin.id);
      await queueInvitationEmail(tx, { ...person, email }, token, admin.name);
      return { id: person.id, token, expiresAt };
    });
    return {
      user: await loadUser(ctx.db, result.id),
      invitationUrl: invitationUrl(result.token),
      expiresAt: result.expiresAt.toISOString(),
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw fieldError("email", "Someone with this email address already has an account");
    }
    throw error;
  }
}

/** Serializes changes that could remove the last active administrator. */
async function lockAdministrators(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.administrators'))`);
}

export async function updateUser(ctx: ServiceContext, id: string, input: UpdateUser): Promise<User> {
  const admin = requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    await lockAdministrators(tx);
    if (input.role === "superadmin") throw forbidden("Use the reviewed staff mapping for superadmins");
    const user = await requireManagedAccount(tx, ctx, id);
    if (input.role !== undefined && user.managedRole === "superadmin")
      throw forbidden("Use the reviewed staff mapping for superadmins");
    const nextRole = input.role ?? user.role;
    const nextActive = input.isActive ?? user.isActive;
    if (user.id === admin.id) {
      if (!nextActive) throw conflict("You can't deactivate your own account");
      if ((config().IAM_NATIVE || admin.oidc !== "groups") && !roleAtLeast(nextRole, "admin"))
        throw conflict("You can't remove your own administrator role");
    }
    // A group administrator must still be able to disable the former
    // local administrator, even when nobody else holds that stored role.
    if (
      (config().IAM_NATIVE || admin.oidc !== "groups") &&
      roleAtLeast(user.role, "admin") &&
      user.isActive &&
      (!roleAtLeast(nextRole, "admin") || !nextActive)
    ) {
      const [others] = await tx
        .select({ count: count() })
        .from(users)
        .where(
          and(inArray(users.role, ["admin", "superadmin"]), eq(users.isActive, true), ne(users.id, user.id)),
        );
      if ((others?.count ?? 0) === 0) {
        throw conflict("The organization needs at least one active administrator");
      }
    }
    const name = input.name?.trim() ?? user.name;
    if (name !== user.name || nextRole !== user.role || nextActive !== user.isActive) {
      await tx
        .update(users)
        .set({ name, role: nextRole, isActive: nextActive, updatedAt: new Date() })
        .where(eq(users.id, id));
    }
    const subject = { entityType: "user", entityId: id, subjectUserId: id } as const;
    if (name !== user.name) {
      await audit(tx, ctx, { ...subject, action: "user.updated", changes: { name: [user.name, name] } });
    }
    if (nextRole !== user.role) {
      if (config().IAM_NATIVE) await revokeStaffAccess(tx, id);
      await audit(tx, ctx, {
        ...subject,
        category: "security",
        action: "user.role_changed",
        changes: { role: [user.role, nextRole] },
      });
    }
    if (user.isActive && !nextActive) {
      // Reactivation must never bring back a session, grant, trusted browser or invitation.
      const sessionsRevoked = await revokeStaffAccess(tx, id);
      await forgetTrustedBrowsers(tx, id);
      await tx
        .update(invitations)
        .set({ revokedAt: new Date() })
        .where(
          and(eq(invitations.userId, id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)),
        );
      await audit(tx, ctx, {
        ...subject,
        category: "security",
        action: "user.deactivated",
        changes: { sessionsRevoked },
      });
    } else if (!user.isActive && nextActive) {
      await audit(tx, ctx, { ...subject, category: "security", action: "user.activated" });
    }
    if (input.teams) await syncMemberships(tx, ctx, { id, name }, input.teams);
  });
  return loadUser(ctx.db, id);
}

export async function resendInvitation(ctx: ServiceContext, id: string): Promise<InvitationResult> {
  const admin = requireAdmin(ctx);
  const result = await ctx.db.transaction(async (tx) => {
    const user = await requireManagedAccount(tx, ctx, id);
    if (!user.isActive) throw conflict("Reactivate this person before inviting them again");
    const [credential] = await tx
      .execute<{ exists: boolean }>(
        sql`select exists(select 1 from accounts where user_id = ${id} and provider_id = 'credential' and password is not null) as exists`,
      )
      .then((rows) => rows.rows);
    if (credential?.exists) {
      throw conflict("This person already has a password. They can reset it with “Forgot your password?”.");
    }
    const { token, expiresAt } = await createInvitation(tx, id, admin.id);
    await queueInvitationEmail(tx, user, token, admin.name);
    await audit(tx, ctx, {
      category: "security",
      action: "user.invitation_resent",
      entityType: "user",
      entityId: id,
      subjectUserId: id,
    });
    return { token, expiresAt };
  });
  return {
    user: await loadUser(ctx.db, id),
    invitationUrl: invitationUrl(result.token),
    expiresAt: result.expiresAt.toISOString(),
  };
}

export async function revokeUserSessions(ctx: ServiceContext, id: string): Promise<{ revoked: number }> {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    await requireManagedAccount(tx, ctx, id);
    await forgetTrustedBrowsers(tx, id);
    const ended = await tx
      .delete(sessions)
      .where(eq(sessions.userId, id))
      .returning({ expiresAt: sessions.expiresAt });
    // Expired rows go too, but only live sessions count.
    const revoked = ended.filter((session) => session.expiresAt.getTime() > Date.now()).length;
    await audit(tx, ctx, {
      category: "security",
      action: "user.sessions_revoked",
      entityType: "user",
      entityId: id,
      subjectUserId: id,
      changes: { count: revoked },
    });
    return { revoked };
  });
}

/**
 * Recovery when someone lost their authenticator and backup codes: turns
 * two-factor off and signs them out everywhere. They set it up again after
 * signing in (the organization's requirement prompts them).
 */
export async function resetTwoFactor(ctx: ServiceContext, id: string): Promise<User> {
  const admin = requireAdmin(ctx);
  if (id === admin.id) throw conflict("Turn off your own two-factor authentication in your account settings");
  await ctx.db.transaction(async (tx) => {
    const user = await requireManagedAccount(tx, ctx, id);
    if (!user.twoFactorEnabled) throw conflict("This person doesn't use two-factor authentication");
    await tx.delete(twoFactors).where(eq(twoFactors.userId, id));
    await forgetTrustedBrowsers(tx, id);
    await tx.update(users).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(users.id, id));
    const ended = await tx.delete(sessions).where(eq(sessions.userId, id)).returning({ id: sessions.id });
    await audit(tx, ctx, {
      category: "security",
      action: "user.two_factor_reset",
      entityType: "user",
      entityId: id,
      subjectUserId: id,
      changes: { sessionsRevoked: ended.length },
    });
  });
  return loadUser(ctx.db, id);
}
