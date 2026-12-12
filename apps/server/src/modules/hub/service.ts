import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { HubDecision } from "@crm/shared/api/hub";
import { visibleWhere } from "../../access/records";
import type { UserPrincipal } from "../../auth/principal";
import { staffAccess } from "../../auth/staff";
import { hasPasswordAccount, loadUserPrincipal } from "../../auth/resolve";
import { config } from "../../config";
import { audit } from "../../core/audit";
import { requireUser, type ServiceContext } from "../../core/context";
import { randomToken, safeEqual, sha256, signValue, verifySignedValue } from "../../core/crypto";
import { searchCondition } from "../../core/search-text";
import { getSetting } from "../../core/settings";
import { getDb, type DbOrTx } from "../../db/client";
import { contacts, hubGrants, hubRefreshTokens, hubRequests, sessions, users } from "../../db/schema";
import { forbidden, notFound, unauthorized } from "../../http/errors";
import type { TokenRequest } from "./protocol";
import { callback, COMBINED, SCOPE } from "./protocol";

const ACCESS_SECONDS = 300;
const GRANT_MS = 30 * 24 * 60 * 60 * 1000;

function sameInstallation(row: { hubOrigin: string; crmOrigin: string }) {
  return row.hubOrigin === config().HUB_ORIGIN && row.crmOrigin === config().APP_URL;
}

/** Never send OAuth state or the PKCE challenge through sign-in or the SPA. */
export async function beginConsent(origin: string, state: string, challenge: string, followUps: boolean) {
  const [pending] = await getDb()
    .insert(hubRequests)
    .values({
      hubOrigin: origin,
      crmOrigin: config().APP_URL,
      followUps,
      state,
      challenge,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    })
    .returning({ id: hubRequests.id });
  return "/settings/hub/" + pending!.id;
}

function consentSession(context: ServiceContext) {
  const user = requireUser(context);
  if (!user.sessionId) throw unauthorized();
  return { user, sessionId: user.sessionId, purpose: "hub-consent:" + user.sessionId };
}

export async function consentDetails(context: ServiceContext, id: string) {
  const { user, purpose } = consentSession(context);
  const [pending] = await context.db.select().from(hubRequests).where(eq(hubRequests.id, id));
  if (!pending || !sameInstallation(pending) || pending.expiresAt <= new Date()) throw notFound();
  return {
    hubOrigin: pending.hubOrigin,
    followUps: pending.followUps,
    crmOrigin: pending.crmOrigin,
    account: { name: user.name, email: user.email },
    proof: signValue(purpose, id, pending.expiresAt),
  };
}

export async function decideConsent(context: ServiceContext, input: HubDecision) {
  const { user, sessionId, purpose } = consentSession(context);
  const id = verifySignedValue(purpose, input.proof, true);
  if (!id) throw forbidden();
  return context.db.transaction(async (tx) => {
    // Lock the account before issuing a code so concurrent deactivation
    // either revokes this grant or prevents it from being created.
    const [active] = await tx
      .select({ id: users.id })
      .from(users)
      .innerJoin(sessions, eq(sessions.userId, users.id))
      .where(
        and(
          eq(users.id, user.id),
          eq(users.isActive, true),
          eq(sessions.id, sessionId),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .for("share", { of: users });
    if (!active) throw unauthorized();
    const [pending] = await tx.delete(hubRequests).where(eq(hubRequests.id, id)).returning();
    if (!pending || !sameInstallation(pending) || pending.expiresAt <= new Date()) throw notFound();
    // A cached contact-only approval screen must never authorize writes.
    if (input.approve && pending.followUps !== (input.followUps ?? false)) throw forbidden();
    const url = new URL(callback(pending.hubOrigin));
    url.searchParams.set("state", pending.state);
    if (!input.approve) {
      url.searchParams.set("error", "access_denied");
    } else {
      const code = randomToken();
      const [grant] = await tx
        .insert(hubGrants)
        .values({
          userId: user.id,
          hubOrigin: pending.hubOrigin,
          followUps: pending.followUps,
          crmOrigin: pending.crmOrigin,
          challenge: pending.challenge,
          codeHash: sha256(code),
          expiresAt: new Date(Date.now() + 60_000),
        })
        .returning({ id: hubGrants.id });
      await audit(tx, context, {
        action: "hub.approved",
        category: "security",
        entityType: "hub_grant",
        entityId: grant!.id,
        subjectUserId: user.id,
      });
      url.searchParams.set("code", code);
    }
    return { redirect: url.href };
  });
}

/** Apply the current password-account enrollment rule even to old grants. */
async function eligibleAccount(db: DbOrTx, userId: string) {
  const [user] = await db
    .select({
      id: users.id,
      name: users.name,
      twoFactorEnabled: users.twoFactorEnabled,
      hasPassword: hasPasswordAccount,
    })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.isActive, true)));
  const access = await staffAccess(db, userId);
  if (
    !user ||
    !access ||
    (!access.revision &&
      user.hasPassword &&
      !user.twoFactorEnabled &&
      (await getSetting(db, "requireTwoFactor")))
  )
    return null;
  return { id: user.id, name: user.name };
}

function grantForRefresh(db: DbOrTx, hash: string) {
  return inArray(
    hubGrants.id,
    db.select({ id: hubRefreshTokens.grantId }).from(hubRefreshTokens).where(eq(hubRefreshTokens.hash, hash)),
  );
}

/** Serialize all exchanges on the grant row. Return null (don't throw) on
 * reuse so that revocation commits even though the exchange fails. */
export async function issueTokens(input: TokenRequest) {
  return getDb().transaction(async (tx) => {
    const byCode = input.grant_type === "authorization_code";
    const hash = sha256(byCode ? input.code : input.refresh_token);
    const [grant] = await tx
      .select()
      .from(hubGrants)
      .where(byCode ? eq(hubGrants.codeHash, hash) : grantForRefresh(tx, hash))
      .for("update");
    const now = Date.now();
    if (!grant || !sameInstallation(grant) || grant.revokedAt || grant.expiresAt.getTime() <= now)
      return null;
    if (byCode) {
      const challenge = createHash("sha256").update(input.code_verifier).digest("base64url");
      if (input.redirect_uri !== callback(grant.hubOrigin) || !safeEqual(challenge, grant.challenge))
        return null;
    }
    const replay = byCode ? grant.refreshHash !== null : grant.refreshHash !== hash;
    const account = await eligibleAccount(tx, grant.userId);
    if (replay || !account) {
      await tx.update(hubGrants).set({ revokedAt: new Date() }).where(eq(hubGrants.id, grant.id));
      return null;
    }
    const expiresAt = byCode ? new Date(now + GRANT_MS) : grant.expiresAt;
    const expiresIn = Math.min(ACCESS_SECONDS, Math.floor((expiresAt.getTime() - now) / 1000));
    if (expiresIn < 1) return null;
    const access = "hub_at_" + randomToken();
    const refresh = "hub_rt_" + randomToken();
    const refreshHash = sha256(refresh);
    await tx.insert(hubRefreshTokens).values({ grantId: grant.id, hash: refreshHash });
    await tx
      .update(hubGrants)
      .set({
        expiresAt,
        refreshHash,
        accessHash: sha256(access),
        accessExpiresAt: new Date(now + expiresIn * 1000),
      })
      .where(eq(hubGrants.id, grant.id));
    return {
      token_type: "Bearer",
      access_token: access,
      expires_in: expiresIn,
      refresh_token: refresh,
      scope: grant.followUps ? COMBINED : SCOPE,
      account,
    };
  });
}

export async function revokeToken(token: string) {
  const hash = sha256(token);
  const db = getDb();
  await db
    .update(hubGrants)
    .set({ revokedAt: new Date() })
    .where(and(isNull(hubGrants.revokedAt), or(eq(hubGrants.accessHash, hash), grantForRefresh(db, hash))));
}

export async function listConnections(context: ServiceContext) {
  const user = requireUser(context);
  const rows = await context.db
    .select({
      id: hubGrants.id,
      hubOrigin: hubGrants.hubOrigin,
      followUps: hubGrants.followUps,
      createdAt: hubGrants.createdAt,
      expiresAt: hubGrants.expiresAt,
    })
    .from(hubGrants)
    .where(
      and(eq(hubGrants.userId, user.id), isNull(hubGrants.revokedAt), gt(hubGrants.expiresAt, new Date())),
    )
    .orderBy(desc(hubGrants.createdAt));
  return {
    items: rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    })),
  };
}

export async function disconnect(context: ServiceContext, id: string) {
  const user = requireUser(context);
  await context.db.transaction(async (tx) => {
    const [grant] = await tx
      .update(hubGrants)
      .set({ revokedAt: new Date() })
      .where(and(eq(hubGrants.id, id), eq(hubGrants.userId, user.id), isNull(hubGrants.revokedAt)))
      .returning({ id: hubGrants.id });
    if (!grant) throw notFound();
    await audit(tx, context, {
      action: "hub.revoked",
      category: "security",
      entityType: "hub_grant",
      entityId: id,
      subjectUserId: user.id,
    });
  });
}

/** Resolve only inside the delegated endpoints. Never turn this bearer
 * token into an ordinary session, API key or general-purpose request context. */
export async function lookupAccess(token: string, needsFollowUps = false) {
  const db = getDb();
  const [grant] = await db
    .select()
    .from(hubGrants)
    .where(eq(hubGrants.accessHash, sha256(token)));
  if (!grant) throw unauthorized();
  if ((needsFollowUps && !grant.followUps) || grant.revokedAt || !sameInstallation(grant)) throw forbidden();
  const now = new Date();
  if (!grant.accessExpiresAt || grant.accessExpiresAt <= now || grant.expiresAt <= now) throw unauthorized();
  if (!(await eligibleAccount(db, grant.userId))) throw forbidden();
  const principal = await loadUserPrincipal(db, grant.userId);
  if (!principal) throw forbidden();
  return principal;
}

export async function lookupContacts(principal: UserPrincipal, query: string) {
  const db = getDb();
  const name = sql<string>`trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName}))`;
  // Intake may have filled a missing surname with the email username.
  // Exclude that placeholder and addresses copied into a name field.
  const realName = sql`${name} <> '' and position('@' in ${name}) = 0 and
    (${contacts.firstName} is not null or ${contacts.lastName} is distinct from split_part(${contacts.email}, '@', 1))`;
  // The general search_text also includes email, phone and custom fields.
  return db
    .select({ id: contacts.id, name })
    .from(contacts)
    .where(
      and(
        visibleWhere({ db, principal }, "contact"),
        realName,
        searchCondition(sql`crm_fold(${name})`, query),
      ),
    )
    .orderBy(contacts.lastName, contacts.firstName, contacts.id)
    .limit(10);
}
