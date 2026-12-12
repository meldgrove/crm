import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as oidc from "openid-client";
import { and, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config";
import { randomToken, sha256 } from "../core/crypto";
import { getDb } from "../db/client";
import { sessions, staffLinks, staffPolicies, verifications } from "../db/schema";
import { activePolicy, configured, confirmStaffIdentity } from "./staff";

const CALLBACK = "/api/auth/callback/oidc";
const STATE_COOKIE = "crm.oidc";
const lifetime = 300;
const cookieOptions = () => ({
  path: "/api/auth",
  httpOnly: true,
  sameSite: "lax" as const,
  secure: config().APP_URL.startsWith("https:"),
});
const pending = z.object({
  revision: z.uuid(),
  verifier: z.string(),
  nonce: z.string(),
  redirect: z.string(),
});

async function provider() {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = config();
  if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) throw new Error("Missing provider");
  const issuer = new URL(OIDC_ISSUER);
  const local = issuer.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(issuer.hostname);
  const client = await oidc.discovery(issuer, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, undefined, {
    execute: [...(local ? [oidc.allowInsecureRequests] : []), oidc.enableNonRepudiationChecks],
    timeout: 10,
  });
  const metadata = client.serverMetadata();
  if (metadata.issuer !== OIDC_ISSUER || !metadata.jwks_uri) throw new Error("Unexpected provider");
  return client;
}

// The browser holds a random binding. The PKCE verifier and nonce never
// leave the server. Consume a pending login once, before exchanging its code.
async function start(callbackURL: string) {
  const db = getDb();
  const current = await activePolicy(db);
  if (!current || !configured(current.policy)) return null;
  const { APP_URL, OIDC_SCOPES } = config();
  const redirect = new URL(callbackURL, APP_URL);
  const origin = new URL(APP_URL);
  if (
    redirect.origin !== origin.origin ||
    redirect.protocol !== origin.protocol ||
    redirect.username ||
    redirect.password
  )
    return null;
  const client = await provider();
  const verifier = oidc.randomPKCECodeVerifier();
  const nonce = oidc.randomNonce();
  const state = oidc.randomState();
  const binding = randomToken();
  const url = oidc.buildAuthorizationUrl(client, {
    redirect_uri: APP_URL + CALLBACK,
    scope: OIDC_SCOPES,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
  });
  // Remove abandoned sign-in attempts even on OIDC-only installations.
  await db.delete(verifications).where(lte(verifications.expiresAt, new Date()));
  await db.insert(verifications).values({
    identifier: "staff-oidc:" + sha256(state + "." + binding),
    value: JSON.stringify({ revision: current.id, nonce, verifier, redirect: redirect.href }),
    expiresAt: new Date(Date.now() + lifetime * 1000),
  });
  return { binding, url: url.href };
}

async function complete(request: Request, binding: string) {
  const db = getDb();
  const url = new URL(config().APP_URL + CALLBACK);
  url.search = new URL(request.url).search;
  const state = url.searchParams.get("state");
  if (!state || !binding) return null;
  const [saved] = await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.identifier, "staff-oidc:" + sha256(state + "." + binding)),
        gt(verifications.expiresAt, new Date()),
      ),
    )
    .returning();
  if (!saved) return null;
  const { revision, nonce, verifier, redirect } = pending.parse(JSON.parse(saved.value));
  const current = await activePolicy(db);
  if (!current || revision !== current.id || !configured(current.policy)) return null;
  const client = await provider();
  const tokens = await oidc.authorizationCodeGrant(client, url, {
    expectedNonce: nonce,
    expectedState: state,
    pkceCodeVerifier: verifier,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (
    !claims ||
    (((Array.isArray(claims.aud) && claims.aud.length > 1) || claims.azp !== undefined) &&
      claims.azp !== config().OIDC_CLIENT_ID)
  )
    return null;
  const account = await db.transaction((tx) => confirmStaffIdentity(tx, revision, claims));
  return account ? { ...account, revision, redirect } : null;
}

// Keep Better Auth's own session and cookie implementation. No account
// linking, email lookup, password fallback or provider tokens are involved.
export const staffOIDC = {
  id: "staff-oidc",
  endpoints: {
    startStaffLogin: createAuthEndpoint(
      "/staff-oidc/start",
      {
        method: "POST",
        body: z.object({ provider: z.literal("oidc"), callbackURL: z.string().max(2048).default("/") }),
      },
      async (ctx) => {
        const login = await start(ctx.body.callbackURL).catch(() => null);
        if (!login) throw new APIError("FORBIDDEN", { message: "Single sign-on is unavailable." });
        ctx.setCookie(STATE_COOKIE, login.binding, { ...cookieOptions(), maxAge: lifetime });
        return ctx.json({ url: login.url, redirect: true });
      },
    ),
    completeStaffLogin: createAuthEndpoint(
      "/staff-oidc/callback",
      { method: "GET", requireRequest: true },
      async (ctx) => {
        const binding = ctx.getCookie(STATE_COOKIE) ?? "";
        ctx.setCookie(STATE_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
        const denied = () => ctx.redirect(config().APP_URL + "/login?error=access_denied");
        const login = await complete(ctx.request, binding).catch(() => null);
        if (!login) throw denied();
        const user = await ctx.context.internalAdapter.findUserById(login.userId);
        if (!user) throw denied();
        const session = await ctx.context.internalAdapter.createSession(user.id);
        if (!session) throw denied();
        // A concurrent deactivation or group denial between token verification
        // and session creation must not leave a usable session behind.
        const [bound] = await getDb()
          .update(sessions)
          .set({ staffRevision: login.revision, expiresAt: login.validUntil })
          .from(staffPolicies)
          .innerJoin(staffLinks, eq(staffLinks.revision, staffPolicies.id))
          .where(
            and(
              eq(sessions.id, session.id),
              eq(sessions.userId, user.id),
              eq(staffPolicies.id, login.revision),
              eq(staffPolicies.active, true),
              eq(staffLinks.userId, user.id),
              eq(staffLinks.validUntil, login.validUntil),
              gt(staffLinks.validUntil, new Date()),
            ),
          )
          .returning({ id: sessions.id });
        if (!bound) {
          await getDb().delete(sessions).where(eq(sessions.id, session.id));
          throw denied();
        }
        await setSessionCookie(ctx, { session: { ...session, expiresAt: login.validUntil }, user });
        throw ctx.redirect(login.redirect);
      },
    ),
  },
} satisfies BetterAuthPlugin;
