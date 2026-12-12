import { CLIENT_IP_HEADER } from "../http/client-ip";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { getDb } from "../db/client";
import { auditLog, users } from "../db/schema";
import { logger } from "../logger";

/**
 * Security events of the authentication library (sign-ins, password and
 * two-factor changes, passkeys) written to the audit log with category
 * `security`. The person the event is about is `subjectUserId`.
 */
export type SecurityEvent = {
  action: string;
  userId: string;
  /** Who acted; defaults to the person themself. */
  actor?: { kind: string; id: string | null; label: string | null };
  changes?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
};

const IP_PATTERN = /^[0-9a-f.:]+$/i;

/** A value for the `inet` column, or null. */
export function auditIp(value: string | null | undefined): string | null {
  return value && value.length <= 64 && IP_PATTERN.test(value) ? value : null;
}

/** Client IP and user agent of an authentication request (the app passes the IP it trusts in a header). */
export function requestMeta(headers: Headers | null | undefined): {
  ip: string | null;
  userAgent: string | null;
} {
  if (!headers) return { ip: null, userAgent: null };
  return {
    ip: auditIp(headers.get(CLIENT_IP_HEADER)),
    userAgent: headers.get("user-agent")?.slice(0, 500) ?? null,
  };
}

export async function recordSecurityEvent(db: DbOrTx, event: SecurityEvent): Promise<void> {
  let actor = event.actor;
  if (!actor) {
    const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, event.userId));
    actor = { kind: "user", id: event.userId, label: user?.name ?? null };
  }
  await db.insert(auditLog).values({
    category: "security",
    action: event.action,
    entityType: "user",
    entityId: event.userId,
    changes: event.changes ?? {},
    actorKind: actor.kind,
    actorId: actor.id,
    actorLabel: actor.label,
    subjectUserId: event.userId,
    ipAddress: auditIp(event.ipAddress),
    userAgent: event.userAgent?.slice(0, 500) ?? null,
  });
}

/** Records an event without failing the request that caused it. */
async function safely(event: SecurityEvent) {
  try {
    await recordSecurityEvent(getDb(), event);
  } catch (error) {
    logger.error({ err: error, action: event.action }, "could not write security event");
  }
}

/** Paths whose sign-in is audited by the plugin below (after the two-factor decision). */
export const PASSWORD_SIGN_IN_PATHS = new Set(["/sign-in/email"]);

/** How a session was started, from the authentication endpoint that created it. */
export function signInMethod(path: string | undefined): string {
  if (!path) return "unknown";
  if (path.startsWith("/sign-in/email")) return "password";
  if (path.startsWith("/two-factor/")) return "two_factor";
  if (path.startsWith("/passkey/")) return "passkey";
  if (
    path === "/staff-oidc/callback" ||
    path.startsWith("/oauth2/") ||
    path.startsWith("/callback/") ||
    path.startsWith("/sign-in/oauth2")
  )
    return "sso";
  return "other";
}

/** Marks a completed sign-in: last sign-in time and a `sign_in` audit entry. */
export async function recordSignIn(
  userId: string,
  method: string,
  meta: { ipAddress?: string | null; userAgent?: string | null },
) {
  try {
    const db = getDb();
    const [user] = await db
      .update(users)
      .set({ lastLoginAt: new Date() })
      .where(eq(users.id, userId))
      .returning({ name: users.name });
    await recordSecurityEvent(db, {
      action: "sign_in",
      userId,
      actor: { kind: "user", id: userId, label: user?.name ?? null },
      changes: { method },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  } catch (error) {
    logger.error({ err: error }, "could not record sign-in");
  }
}

/** A deactivated person tried to start a session. */
export async function recordBlockedSignIn(
  userId: string,
  method: string,
  headers: Headers | null | undefined,
) {
  const meta = requestMeta(headers);
  await safely({
    action: "sign_in.blocked",
    userId,
    changes: { method, reason: "deactivated" },
    ipAddress: meta.ip,
    userAgent: meta.userAgent,
  });
}

type HookContext = {
  path?: string;
  body?: unknown;
  headers?: Headers;
  context: {
    returned?: unknown;
    session: { user: { id: string } } | null;
    newSession: { session: { userId: string; ipAddress?: string | null; userAgent?: string | null } } | null;
  };
};

const AUDITED_PATHS = new Set([
  "/sign-in/email",
  "/change-password",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/passkey/verify-registration",
  "/passkey/delete-passkey",
]);

async function afterAuthRequest(ctx: HookContext) {
  const path = ctx.path ?? "";
  const failed = isAPIError(ctx.context.returned);
  const meta = requestMeta(ctx.headers);
  if (path === "/sign-in/email") {
    const created = ctx.context.newSession;
    if (created) {
      await recordSignIn(created.session.userId, "password", {
        ipAddress: created.session.ipAddress ?? meta.ip,
        userAgent: created.session.userAgent ?? meta.userAgent,
      });
      return;
    }
    if (!failed) return; // A second factor is pending; its verification records the sign-in.
    const email = (ctx.body as { email?: unknown } | undefined)?.email;
    if (typeof email !== "string") return;
    const [user] = await getDb()
      .select({ id: users.id, isActive: users.isActive })
      .from(users)
      .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`);
    // Unknown addresses are not recorded: the log holds no addresses of strangers.
    if (!user) return;
    await safely({
      action: user.isActive ? "sign_in.failed" : "sign_in.blocked",
      userId: user.id,
      changes: { method: "password", reason: user.isActive ? "invalid_credentials" : "deactivated" },
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
    });
    return;
  }
  if (failed) return;
  const userId = ctx.context.session?.user.id;
  if (!userId) return;
  const action = {
    "/change-password": "user.password_changed",
    "/two-factor/disable": "user.two_factor_disabled",
    "/two-factor/generate-backup-codes": "user.backup_codes_regenerated",
    "/passkey/verify-registration": "user.passkey_added",
    "/passkey/delete-passkey": "user.passkey_removed",
  }[path];
  if (action) await safely({ action, userId, ipAddress: meta.ip, userAgent: meta.userAgent });
}

/**
 * Audits authentication events. Listed after the two-factor plugin so a
 * password sign-in is recorded only once its session really exists.
 */
export function securityEvents() {
  return {
    id: "security-events",
    hooks: {
      after: [
        {
          matcher: (context: { path?: string }) => AUDITED_PATHS.has(context.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            await afterAuthRequest(ctx as unknown as HookContext);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
