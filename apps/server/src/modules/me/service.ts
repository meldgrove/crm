import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { resolvePreferences } from "@crm/shared/preferences";
import type { AccountSession, Me, SignOutEverywhereResult, UpdateMe } from "@crm/shared/api/me";
import { sessions, teams, users } from "../../db/schema";
import { hasPasswordAccount, passwordSecurity } from "../../auth/resolve";
import { forgetTrustedBrowsers } from "../../auth/trusted-browsers";
import { readModules } from "../../core/modules";
import { getSettings } from "../../core/settings";
import { decryptSecret } from "../../core/crypto";
import { audit } from "../../core/audit";
import { requireUser, type ServiceContext } from "../../core/context";
import { fieldError, notFound } from "../../http/errors";
import { iso, USER_ID } from "../users/service";

export async function getMe(ctx: ServiceContext): Promise<Me> {
  const principal = requireUser(ctx);
  const [user] = await ctx.db
    .select({
      user: users,
      hasPassword: hasPasswordAccount,
      hasSso: sql<boolean>`exists(select 1 from accounts a where a.user_id = ${USER_ID} and a.provider_id <> 'credential')`,
    })
    .from(users)
    .where(eq(users.id, principal.id));
  if (!user) throw notFound();
  const memberships = principal.teamIds.length
    ? await ctx.db
        .select({ id: teams.id, name: teams.name })
        .from(teams)
        .where(and(inArray(teams.id, principal.teamIds), isNull(teams.archivedAt)))
        .orderBy(teams.name)
    : [];
  const org = await getSettings(ctx.db);
  const { hasPassword, twoFactorEnabled, needsEnrollment } = passwordSecurity(
    Boolean(principal.oidc),
    user.hasPassword,
    user.user.twoFactorEnabled,
  );
  return {
    user: {
      id: user.user.id,
      name: user.user.name,
      email: user.user.email,
      role: principal.role,
      image: user.user.image,
      twoFactorEnabled,
    },
    teams: memberships.map(({ id, name }) => ({
      id,
      name,
      role: principal.leadTeamIds.includes(id) ? "lead" : "member",
    })),
    preferences: resolvePreferences(user.user.preferences, {
      locale: org.defaultLocale,
      timeZone: org.defaultTimeZone,
    }),
    modules: await readModules(ctx.db),
    organization: {
      name: org.organizationName,
      defaultCurrency: org.defaultCurrency,
      defaultTimeZone: org.defaultTimeZone,
      defaultLocale: org.defaultLocale,
      brandColor: org.brandColor,
      logoUrl: org.logoUrl,
    },
    security: {
      hasPassword,
      hasSso: Boolean(principal.oidc || user.hasSso),
      oidc: principal.oidc,
      // Single sign-on only accounts rely on the identity provider's own second factor.
      twoFactorRequired: org.requireTwoFactor && needsEnrollment,
    },
  };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export async function updateMe(ctx: ServiceContext, input: UpdateMe): Promise<Me> {
  const principal = requireUser(ctx);
  if (input.preferences?.timeZone && !isTimeZone(input.preferences.timeZone)) {
    throw fieldError("preferences.timeZone", "Choose a time zone from the list");
  }
  const set: Partial<typeof users.$inferInsert> & { preferences?: unknown } = { updatedAt: new Date() };
  if (input.name !== undefined) set.name = input.name;
  await ctx.db
    .update(users)
    .set({
      ...set,
      ...(input.preferences
        ? { preferences: sql`${users.preferences} || ${JSON.stringify(input.preferences)}::jsonb` }
        : {}),
    })
    .where(eq(users.id, principal.id));
  return getMe(ctx);
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

export async function listMySessions(ctx: ServiceContext): Promise<AccountSession[]> {
  const principal = requireUser(ctx);
  const rows = await ctx.db
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, principal.id), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.updatedAt));
  return rows.map((row) => ({
    id: row.id,
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
    expiresAt: iso(row.expiresAt)!,
    current: row.id === principal.sessionId,
  }));
}

/** Ends one of the person's own sessions (signs that browser out). */
export async function revokeMySession(ctx: ServiceContext, id: string): Promise<void> {
  const principal = requireUser(ctx);
  await ctx.db.transaction(async (tx) => {
    const removed = await tx
      .delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.userId, principal.id)))
      .returning({ id: sessions.id, userAgent: sessions.userAgent });
    if (removed.length === 0) throw notFound();
    await audit(tx, ctx, {
      category: "security",
      action: "user.session_revoked",
      entityType: "user",
      entityId: principal.id,
      subjectUserId: principal.id,
      changes: { userAgent: removed[0]!.userAgent?.slice(0, 200) ?? null },
    });
  });
}

/** Ends every session of the person, including this one. */
export async function signOutEverywhere(ctx: ServiceContext): Promise<SignOutEverywhereResult> {
  const principal = requireUser(ctx);
  const { revoked, hint } = await ctx.db.transaction(async (tx) => {
    await forgetTrustedBrowsers(tx, principal.id);
    const removed = await tx
      .delete(sessions)
      .where(eq(sessions.userId, principal.id))
      .returning({ id: sessions.id, expiresAt: sessions.expiresAt, logout: sessions.nativeLogoutUrl });
    const revoked = removed.filter((session) => session.expiresAt.getTime() > Date.now()).length;
    await audit(tx, ctx, {
      category: "security",
      action: "user.sessions_revoked",
      entityType: "user",
      entityId: principal.id,
      subjectUserId: principal.id,
      changes: { count: revoked, self: true },
    });
    // Only the calling browser can sign out of its own provider session.
    return { revoked, hint: removed.find((row) => row.id === principal.sessionId)?.logout };
  });
  return { revoked, url: hint ? decryptSecret(hint) : undefined };
}
