import { and, eq, lte, sql } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { config } from "../config";
import { sha256 } from "../core/crypto";
import { SIGNING_ALGORITHMS } from "../core/signing";
import { getDb } from "../db/client";
import { iamLogoutReceipts, sessions, staffLinks, staffPolicies, users } from "../db/schema";
import { markSignedOut, zitadelId } from "./native";
import { provider } from "./oidc";
import { recordSecurityEvent } from "./security-events";
import { configured, revokeStaffAccess } from "./staff";

const event = "http://schemas.openid.net/event/backchannel-logout";
const id = z.string().min(1).max(1024);
const claims = z.object({
  jti: id,
  sub: id,
  exp: z.int().positive(),
  iat: z.int().positive(),
  sid: id.optional(),
  nonce: z.never().optional(),
  events: z.object({ [event]: z.object({}) }),
});
const logout = claims.refine((value) => value.exp > value.iat && value.exp - value.iat <= 300);
// ZITADEL can issue a longer-lived JWT. Still accept it only within five minutes.
const bundledLogout = claims
  .extend({
    sub: zitadelId,
    sid: zitadelId,
    jti: id.max(255),
    events: z.object({ [event]: z.strictObject({}) }),
  })
  .refine((value) => value.exp > value.iat);

let keys: { uri: string; set: ReturnType<typeof createRemoteJWKSet> } | undefined;

async function verified(token: string) {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, IAM_BUNDLED } = config();
  const uri = (await provider()).serverMetadata().jwks_uri!;
  if (keys?.uri !== uri) keys = { uri, set: createRemoteJWKSet(new URL(uri), { timeoutDuration: 4000 }) };
  const { payload, protectedHeader } = await jwtVerify(token, keys.set, {
    algorithms: SIGNING_ALGORITHMS,
    issuer: OIDC_ISSUER,
    audience: OIDC_CLIENT_ID,
    // jose adds clock tolerance to the age limit. Keep the bundled five-minute ceiling.
    maxTokenAge: IAM_BUNDLED ? 295 : 300,
    ...(IAM_BUNDLED ? { clockTolerance: 5 } : { typ: "logout+jwt", clockTolerance: 15 }),
  });
  if (!IAM_BUNDLED) return logout.parse(payload);
  z.enum(["JWT", "logout+jwt"]).optional().parse(protectedHeader.typ);
  return bundledLogout.parse(payload);
}

// Provider-to-provider only. Ignore cookies entirely. Keep one replay record
// across replicas and policy changes, in the same transaction as revocation.
export async function backchannelLogout(token: string) {
  if (!config().IAM_NATIVE || !token || token.length > 16384) return false;
  const claims = await verified(token).catch(() => null);
  if (!claims) return false;
  return getDb().transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(staffPolicies)
      .where(eq(staffPolicies.active, true))
      .for("share");
    if (!current || !configured(current.policy)) return false;
    await tx.delete(iamLogoutReceipts).where(lte(iamLogoutReceipts.expiresAt, new Date()));
    const receipt = await tx
      .insert(iamLogoutReceipts)
      .values({
        digest: sha256(JSON.stringify([config().OIDC_ISSUER, config().OIDC_CLIENT_ID, claims.jti])),
        expiresAt: new Date(Date.now() + 360_000),
      })
      .onConflictDoNothing()
      .returning();
    if (!receipt.length) return true;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"iam-sub:" + claims.sub}))`);
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .innerJoin(staffLinks, eq(staffLinks.userId, users.id))
      .where(and(eq(staffLinks.revision, current.id), eq(staffLinks.subject, claims.sub)))
      .for("update", { of: users });
    if (!person) return true;
    if (claims.sid) {
      await markSignedOut(tx, claims.sid, claims.sub);
      await tx
        .delete(sessions)
        .where(
          and(
            eq(sessions.staffRevision, current.id),
            eq(sessions.nativeSid, claims.sid),
            eq(sessions.userId, person.id),
          ),
        );
    } else {
      await revokeStaffAccess(tx, person.id);
      await recordSecurityEvent(tx, {
        action: "user.iam_revoked",
        userId: person.id,
        actor: { kind: "system", id: null, label: "IAM" },
      });
    }
    return true;
  });
}
