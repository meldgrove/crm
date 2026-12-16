import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config";
import { sha256 } from "../core/crypto";
import type { DbOrTx, Tx } from "../db/client";
import { iamLogoutReceipts, sessions, staffLinks } from "../db/schema";

export const nativeSessionSeconds = 12 * 60 * 60;
export const freshSeconds = 5 * 60;

/**
 * Why a person has no access at the moment:
 * - `denied`: they may not use the CRM;
 * - `expired`: the stored rights are out of date, only a new sign-in renews them;
 * - `unknown`: IAM gave no usable answer, or the CRM's sign-in is not set up.
 * No access follows from any of them. The reason only tells background work
 * whether waiting can help.
 */
export type AccessRefusal = "denied" | "expired" | "unknown";

export const zitadelId = z.string().regex(/^\d{1,32}$/);
const opaque = z.string().min(1).max(1024);
const groups = z.array(z.string()).transform((values) => [...new Set(values)].sort());
const identity = z.object({
  sub: z.string().regex(/^[\x21-\x7e]{1,255}$/),
  sid: opaque,
  mg_rev: opaque,
  mg_protected: z.boolean(),
  groups,
  auth_time: z.int().positive(),
  iat: z.int().positive(),
  exp: z.int().positive(),
});
const status = z.object({
  active: z.literal(true),
  sub: opaque,
  groups,
  protected: z.boolean(),
  revision: opaque,
});

const bundledStatus = status
  .extend({
    issuer: opaque,
    client_id: opaque,
    sub: zitadelId,
    revision: z.string().regex(/^\d{1,32}:\d{1,32}$/),
  })
  .strict();

export function nativeIdentity(claims: Record<string, unknown>, fresh: boolean) {
  const result = identity.safeParse(claims);
  if (!result.success) return null;
  const { auth_time, iat, exp } = result.data;
  const now = Date.now() / 1000;
  if (
    exp <= now ||
    auth_time > iat ||
    iat > now + 30 ||
    auth_time + (fresh ? freshSeconds : nativeSessionSeconds) <= now
  )
    return null;
  return result.data;
}

export function unchanged(left: string[] | null, right: string[]) {
  return left && left.length === right.length && left.every((value, i) => value === right[i]);
}

// A browser check includes the provider session. Background work and personal
// grants have no browser and must check the person independently of sign-out.
export async function accessStatus(
  sub: string,
  sid: string | undefined,
  maxAgeSeconds: number,
): Promise<{ current: z.infer<typeof status>; validUntil: Date } | AccessRefusal> {
  const {
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: client_id,
    OIDC_CLIENT_SECRET,
    IAM_ZITADEL_TOKEN,
    IAM_ORIGIN,
    IAM_BUNDLED,
  } = config();
  if (
    IAM_BUNDLED &&
    (!zitadelId.safeParse(sub).success || (sid !== undefined && !zitadelId.safeParse(sid).success))
  )
    return "unknown";
  const validUntil = new Date(Date.now() + Math.min(maxAgeSeconds, 600) * 1000);
  try {
    const response = await fetch(
      IAM_ZITADEL_TOKEN
        ? IAM_ORIGIN + (IAM_BUNDLED ? "/api/v1/bundled/status" : "/pilot/status")
        : issuer + "/native/status",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(IAM_ZITADEL_TOKEN && { authorization: "Bearer " + IAM_ZITADEL_TOKEN }),
        },
        body: JSON.stringify(
          IAM_ZITADEL_TOKEN
            ? { issuer, client_id, sub, sid }
            : { client_id, client_secret: OIDC_CLIENT_SECRET, sub, sid },
        ),
        signal: AbortSignal.timeout(4000),
        redirect: "error",
        cache: "no-store",
      },
    );
    if (!response.ok) return "unknown";
    const data: unknown = await response.json();
    if (IAM_BUNDLED && z.strictObject({ active: z.literal(false) }).safeParse(data).success) return "denied";
    if (
      IAM_ZITADEL_TOKEN &&
      !z.object({ issuer: z.literal(issuer), client_id: z.literal(client_id) }).safeParse(data).success
    )
      return "unknown";
    if (z.object({ active: z.literal(false) }).safeParse(data).success) return "denied";
    const current = IAM_BUNDLED ? bundledStatus.parse(data) : status.parse(data);
    return current.sub === sub && validUntil > new Date() ? { current, validUntil } : "unknown";
  } catch {
    // Network failures and incomplete responses must never renew access.
    return "unknown";
  }
}

/**
 * Why a person whose stored rights are gone has no access. IAM signs people
 * out of the CRM after every change of their groups, so only IAM can tell
 * whether they may sign in again.
 */
export async function signedOutRefusal(sub: string, maxAgeSeconds: number): Promise<AccessRefusal> {
  const result = await accessStatus(sub, undefined, maxAgeSeconds);
  return typeof result === "string" ? result : "expired";
}

// ZITADEL verifies the identity. Only IAM supplies access claims.
export async function approvedIdentity(
  claims: Record<string, unknown>,
  fresh: boolean,
  maxAgeSeconds: number,
) {
  const login = identity.pick({ sub: true, sid: true }).safeParse(claims);
  if (!login.success) return null;
  const result = await accessStatus(login.data.sub, login.data.sid, maxAgeSeconds);
  if (typeof result === "string") return null;
  const { current, validUntil } = result;
  const native = nativeIdentity(
    config().IAM_ZITADEL_TOKEN
      ? { ...claims, mg_rev: current.revision, mg_protected: current.protected, groups: current.groups }
      : claims,
    fresh,
  );
  if (!native || native.mg_rev !== current.revision || !unchanged(native.groups, current.groups)) return null;
  return { native, validUntil, protected: current.protected };
}

export async function verifyNative(
  sub: string,
  sid: string | undefined,
  revision: string,
  expectedGroups: string[],
  maxAgeSeconds: number,
  privileged = false,
): Promise<Date | AccessRefusal> {
  const result = await accessStatus(sub, sid, maxAgeSeconds);
  if (typeof result === "string") return result;
  if (privileged && !result.current.protected) return "denied";
  if (result.current.revision !== revision || !unchanged(result.current.groups, expectedGroups))
    return "expired";
  return result.validUntil;
}

// Session and directory deadlines are separate. A second browser or a Hub
// refresh cannot extend the authority check for an older browser. Null: the
// person has access.
export async function nativeRefusal(
  db: DbOrTx,
  link: typeof staffLinks.$inferSelect,
  sessionId: string | undefined,
  maxAgeSeconds: number,
): Promise<AccessRefusal | null> {
  if (!link.nativeRevision || !link.nativeGroups || !link.validUntil) return "expired";
  const [session] = sessionId
    ? await db
        .select({
          sid: sessions.nativeSid,
          until: sessions.nativeValidUntil,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.id, sessionId),
            eq(sessions.userId, link.userId),
            eq(sessions.staffRevision, link.revision),
            gt(sessions.expiresAt, new Date()),
          ),
        )
    : [];
  if (sessionId && (!session?.sid || !session.until)) return "expired";
  const now = new Date();
  if (link.validUntil > now && (!sessionId || (session?.until && session.until > now))) return null;
  const until = await verifyNative(
    link.subject,
    session?.sid ?? undefined,
    link.nativeRevision,
    link.nativeGroups,
    maxAgeSeconds,
    link.directoryRole === "admin" || link.directoryRole === "superadmin",
  );
  if (!(until instanceof Date)) return until;
  // Compare against the original snapshot. A concurrent logout, policy
  // replacement or fresh sign-in must never resurrect old authorizations.
  const [updated] = await db
    .update(staffLinks)
    .set({ validUntil: until })
    .where(
      and(
        eq(staffLinks.revision, link.revision),
        eq(staffLinks.userId, link.userId),
        isNotNull(staffLinks.validUntil),
        eq(staffLinks.nativeRevision, link.nativeRevision),
        eq(staffLinks.nativeGroups, link.nativeGroups),
      ),
    )
    .returning({ id: staffLinks.userId });
  if (!updated) return "expired";
  if (sessionId && session?.sid) {
    const [live] = await db
      .update(sessions)
      .set({ nativeValidUntil: until })
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.userId, link.userId),
          eq(sessions.nativeSid, session.sid),
          eq(sessions.staffRevision, link.revision),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .returning({ id: sessions.id });
    if (!live) return "expired";
  }
  return until > new Date() ? null : "expired";
}

// A logout can arrive after IAM accepted a code but before Better Auth
// has created the local session row. Serialize the final binding and logout
// on the same sid. A notification that wins the race leaves a short tombstone.
function browserDigest(sid: string, sub: string) {
  return sha256(JSON.stringify(["sid", config().OIDC_ISSUER, config().OIDC_CLIENT_ID, sid, sub]));
}

export async function markSignedOut(tx: Tx, sid: string, sub: string) {
  const digest = browserDigest(sid, sub);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${digest}))`);
  await tx
    .insert(iamLogoutReceipts)
    .values({
      digest,
      expiresAt: new Date(Date.now() + 600_000),
    })
    .onConflictDoNothing();
}

export async function signedOut(tx: Tx, sid: string, sub: string) {
  const digest = browserDigest(sid, sub);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${digest}))`);
  const [ended] = await tx
    .select()
    .from(iamLogoutReceipts)
    .where(and(eq(iamLogoutReceipts.digest, digest), gt(iamLogoutReceipts.expiresAt, new Date())));
  return !!ended;
}
