import { createHash, createHmac, randomBytes, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, getPool } from "../db/client";
import { switcher } from "../modules/switcher/service";
import { createApp } from "../http/app";
import {
  accounts,
  settings,
  auditLog,
  contacts,
  forms,
  hubGrants,
  invitations,
  objectGrants,
  sessions,
  staffLinks,
  staffPolicies,
  teamMembers,
  users,
} from "../db/schema";
import { config, resetConfigForTests } from "../config";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../test/helpers";
import { runCli } from "../cli/main";
import { switchAccess, switchIdentity } from "../switch-access";
import { confirmStaffIdentity, staffAccess } from "./staff";
import { principalForApiKey } from "./api-keys";
import { issueTokens, lookupAccess } from "../modules/hub/service";
import { callback } from "../modules/hub/protocol";
import { sha256 } from "../core/crypto";

const ORIGIN = { origin: "http://localhost:3000" };
const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
// The provider's algorithm: RS256 today, ES256 is accepted too, RS384 is not.
let alg: "RS256" | "ES256" | "RS384" = "RS256";
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const signingKid = () => (alg === "RS256" ? "staff" : alg);
const signature = (data: string) =>
  alg === "ES256"
    ? sign("sha256", Buffer.from(data), { key: ec.privateKey, dsaEncoding: "ieee-p1363" })
    : sign(alg === "RS384" ? "sha384" : "sha256", Buffer.from(data), key.privateKey);
let provider: Server;
let issuer: string;
let claims: Record<string, unknown>;
let nonce: string;
let badSignature = false;
let outage = false;
let statusOverride: Record<string, unknown> = {};
let checked: Record<string, unknown>[] = [];
let clientAuth: URLSearchParams | undefined;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
beforeAll(async () => {
  provider = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (outage) {
      res.statusCode = 503;
      res.end("{}");
      return;
    }
    const path = req.url?.replace(/^\/replacement/, "");
    if (path === "/.well-known/openid-configuration") {
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: issuer + "/authorize",
          token_endpoint: issuer + "/token",
          jwks_uri: issuer + "/jwks",
          end_session_endpoint: issuer + "/logout",
          id_token_signing_alg_values_supported: ["RS256", "ES256", "RS384"],
        }),
      );
    } else if (path === "/jwks") {
      res.end(
        JSON.stringify({
          keys: [
            { ...key.publicKey.export({ format: "jwk" }), kid: "staff", alg: "RS256", use: "sig" },
            { ...key.publicKey.export({ format: "jwk" }), kid: "RS384", alg: "RS384", use: "sig" },
            { ...ec.publicKey.export({ format: "jwk" }), kid: "ES256", alg: "ES256", use: "sig" },
          ],
        }),
      );
    } else if (path === "/native/status") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const input = JSON.parse(body) as Record<string, unknown>;
        checked.push(input);
        res.end(
          JSON.stringify({
            active: true,
            sub: input.sub,
            groups: claims.groups,
            revision: claims.mg_rev,
            protected: claims.mg_protected,
            ...statusOverride,
          }),
        );
      });
    } else if (path === "/token") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        clientAuth = new URLSearchParams(body);
      });
      const now = Math.floor(Date.now() / 1000);
      const data =
        encode({ alg, kid: signingKid() }) +
        "." +
        encode({
          iss: issuer,
          aud: "crm",
          sub: "subject-1",
          iat: now,
          exp: now + 3600,
          nonce,
          email: "admin@example.org",
          email_verified: true,
          ...claims,
        });
      const signed = signature(data + (badSignature ? "x" : ""));
      res.end(
        JSON.stringify({
          access_token: "access",
          token_type: "Bearer",
          id_token: data + "." + signed.toString("base64url"),
        }),
      );
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  process.env.OIDC_ISSUER = issuer;
  process.env.OIDC_CLIENT_ID = "crm";
  process.env.OIDC_CLIENT_SECRET = "example";
  process.env.OIDC_AUTO_CREATE_USERS = "true";
  process.env.HUB_ORIGIN = "https://hub.example.org";
  resetConfigForTests();
});
afterAll(async () => {
  await new Promise<void>((resolve) => provider.close(() => resolve()));
});
beforeEach(async () => {
  delete process.env.IAM_NATIVE;
  statusOverride = {};
  checked = [];
  clientAuth = undefined;
  issuer = new URL(issuer).origin;
  process.env.OIDC_ISSUER = issuer;
  resetConfigForTests();
  await resetDatabase();
  claims = {};
  badSignature = false;
  alg = "RS256";
  outage = false;
});

const local = () => ({ issuer, clientId: "crm", mode: "local", maxAgeSeconds: 600 });
async function cli(args: string[], input: unknown = {}, expected = 0) {
  let out = "",
    error = "";
  const result = await runCli(["staff", ...args], {
    readStdin: async () => JSON.stringify(input),
    out: (s) => {
      out += s;
    },
    err: (s) => {
      error += s;
    },
  });
  expect(result, error).toBe(expected);
  return JSON.parse(out || "{}") as { revision: string; review: string };
}
async function apply(input: unknown) {
  const { review } = await cli(["plan"], input);
  return cli(["apply", "--review", review], input);
}
function cookies(headers: Headers) {
  return headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
}
async function begin() {
  const response = await request("POST", "/api/auth/sign-in/social", {
    headers: ORIGIN,
    body: { provider: "oidc", callbackURL: "/contacts", requestSignUp: true },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const params = new URL(response.body.url).searchParams;
  expect(params.get("code_challenge_method")).toBe("S256");
  if (process.env.IAM_NATIVE === "1") expect(params.get("scope")).toBe("openid profile email groups");
  nonce = params.get("nonce")!;
  return {
    path: "/api/auth/callback/oidc?code=example&state=" + params.get("state"),
    cookie: cookies(response.headers),
  };
}
async function login(success: boolean) {
  const { path, cookie } = await begin();
  const response = await request("GET", path, { cookie });
  expect(response.headers.get("location"), JSON.stringify(response.body)).toBe(
    ORIGIN.origin + (success ? "/contacts" : "/login?error=access_denied"),
  );
  return cookies(response.headers);
}

describe("staff identity", () => {
  it("checks once without prompting and uses this session for provider logout", async () => {
    const user = await createUser({ role: "admin" });
    await apply({ policy: local(), links: [{ userId: user.id, subject: "subject-1" }] });
    const callbackURL = "/login?redirect=%2Fcontacts&checked=true";
    const response = await request("POST", "/api/auth/sign-in/social", {
      headers: ORIGIN,
      body: { provider: "oidc", callbackURL, additionalParams: { prompt: "none" } },
    });
    const params = new URL(response.body.url).searchParams;
    expect(params.get("prompt")).toBe("none");
    const returned = await request(
      "GET",
      "/api/auth/callback/oidc?error=login_required&state=" + params.get("state"),
      { cookie: cookies(response.headers) },
    );
    expect(returned.headers.get("location")).toBe(ORIGIN.origin + callbackURL);
    expect(await getDb().$count(sessions)).toBe(0);
    const cookie = await login(true);
    const result = await request("POST", "/api/auth/sign-out", { cookie, body: {} });
    const url = new URL(result.body.url);
    expect(url.origin + url.pathname).toBe(issuer + "/logout");
    expect(url.searchParams.get("id_token_hint")).toBeTruthy();
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(ORIGIN.origin + "/");
    expect((await me(cookie)).status).toBe(401);
  });

  it("ends all CRM sessions but returns only the calling browser's logout hint", async () => {
    const user = await createUser({ role: "admin" });
    await apply({ policy: local(), links: [{ userId: user.id, subject: "subject-1" }] });
    const first = await login(true);
    const second = await login(true);
    const result = await request("POST", "/api/v1/me/sign-out-everywhere", { cookie: second });
    expect(result.body.revoked).toBe(2);
    const url = new URL(result.body.url);
    expect(url.origin + url.pathname).toBe(issuer + "/logout");
    const payload = url.searchParams.get("id_token_hint")!.split(".")[1]!;
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toMatchObject({ nonce });
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(401);
  });

  it("applies the same enrollment decision to sessions and Hub across a staff migration", async () => {
    const user = await createUser({ role: "admin", password: "legacy-password" });
    const old = await signIn(user.email, "legacy-password");
    const previous = await grant(user.id);
    await getDb().insert(settings).values({ key: "requireTwoFactor", value: true });
    expect((await me(old)).body.security.twoFactorRequired).toBe(true);
    expect((await request("GET", "/api/v1/contacts", { cookie: old })).status).toBe(403);
    await expect(lookupAccess(previous.access_token)).rejects.toMatchObject({ status: 403 });

    await apply({ policy: local(), links: [{ userId: user.id, subject: "subject-1" }] });
    expect((await me(old)).status).toBe(401);
    const cookie = await login(true);
    expect((await me(cookie)).body.security).toMatchObject({
      twoFactorRequired: false,
      hasPassword: false,
      oidc: "local",
    });
    expect((await request("GET", "/api/v1/contacts", { cookie })).status).toBe(200);
    await expect(lookupAccess(previous.access_token)).rejects.toMatchObject({ status: 403 });
    const current = await grant(user.id);
    expect(current.account).toEqual({ id: user.id, name: user.name });
    expect((await lookupAccess(current.access_token)).id).toBe(user.id);
  });

  it("locks a fresh install until explicit bootstrap and refuses a reused email", async () => {
    const db = getDb();
    await db.delete(staffPolicies);
    await db.insert(forms).values({ title: "Public example", slug: "survey", status: "published" });
    expect((await createApp().request("/public/forms/survey")).status).toBe(200);
    expect((await request("GET", "/api/v1/auth-config")).body).toMatchObject({
      needsSetup: false,
      passwordLogin: false,
      sso: { enabled: false },
    });
    expect(
      (
        await request("POST", "/api/v1/setup", {
          body: {
            name: "Example",
            organizationName: "Example",
            email: "admin@example.org",
            password: "long-test-password",
          },
          headers: ORIGIN,
        })
      ).status,
    ).toBe(409);
    expect((await request("POST", "/api/auth/sign-in/email", { headers: ORIGIN, body: {} })).status).toBe(
      403,
    );
    const input = {
      policy: local(),
      bootstrap: { name: "Example", email: "admin@example.org", subject: "subject-1" },
      links: [],
    };
    await cli(["plan"], input);
    expect(await db.select().from(users)).toHaveLength(0);
    await apply(input);
    claims = { sub: "another-person" };
    await login(false);
    expect(await db.select().from(users)).toHaveLength(1);
    claims = { email: "changed@example.org" };
    const cookie = await login(true);
    const me = await request("GET", "/api/v1/me", { cookie });
    expect(me.body.user).toMatchObject({ role: "admin", email: "admin@example.org" });
    expect(
      (
        await request("POST", "/api/auth/passkey/generate-authenticate-options", {
          headers: ORIGIN,
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(await db.select().from(staffLinks)).toHaveLength(1);
  });

  it("limits the local superadmin flag to bootstrap or an existing admin in local mode", async () => {
    const db = getDb();
    await db.delete(staffPolicies);
    const bootstrap = { name: "First", email: "first@example.org", subject: "subject-1", superadmin: true };
    const input = { policy: local(), bootstrap, links: [] };
    expect(await cli(["plan"], input)).toMatchObject({ localSuperadmins: 1 });
    await apply(input);
    const cookie = await login(true);
    const me = await request("GET", "/api/v1/me", { cookie });
    expect(me.body.user.role).toBe("superadmin");
    const [member] = await db
      .insert(users)
      .values({ name: "Member", email: "member@example.org", role: "member" })
      .returning({ id: users.id });
    const links = [
      { userId: me.body.user.id, subject: bootstrap.subject },
      { userId: member!.id, subject: "member-2", superadmin: true },
    ];
    await cli(["plan"], { policy: local(), links }, 1);
    const policy = {
      ...local(),
      mode: "groups",
      claim: "groups",
      roles: [{ group: "admins", role: "admin" }],
      teams: [],
    };
    await cli(["plan"], { policy, links: [{ ...links[0], superadmin: true }], unassigned: [member!.id] }, 1);
  });

  it("audits a Hub connection offer without saving the code or treating the app name as a UUID", async () => {
    const admin = await createUser({ role: "admin" });
    await apply({ policy: local(), links: [{ userId: admin.id, subject: "subject-1", superadmin: true }] });
    const cookie = await login(true);
    const origin = "https://crm.example.org";
    vi.stubEnv("APP_URL", origin);
    resetConfigForTests();
    try {
      const offer = await request("POST", "/api/v1/switcher", {
        cookie,
        headers: { origin },
        body: { action: "offer" },
      });
      expect(offer.status, JSON.stringify(offer.body)).toBe(200);
      expect(offer.body.code).toHaveLength(43);
      const entries = await getDb().select().from(auditLog).where(eq(auditLog.action, "switcher.offer"));
      expect(entries).toMatchObject([{ entityId: null, changes: { app: "hub" } }]);
      expect(JSON.stringify(entries)).not.toContain(offer.body.code);
    } finally {
      vi.unstubAllEnvs();
      resetConfigForTests();
    }
  });

  it("requires an explicit local designation for a superadmin and checks destination admission without sessions", async () => {
    const db = getDb();
    const admin = await createUser({ role: "admin" });
    const other = await createUser({ role: "admin" });
    const links = [
      { userId: admin.id, subject: "subject-1" },
      { userId: other.id, subject: "subject-2", superadmin: true },
    ];
    await apply({ policy: local(), links });
    expect(await cli(["status"])).toMatchObject({
      people: expect.arrayContaining([
        expect.objectContaining({ id: admin.id, localSuperadmin: false }),
        expect.objectContaining({ id: other.id, localSuperadmin: true }),
      ]),
    });
    const identity = { issuer, subject: "subject-1" };
    expect(await switchIdentity(admin.id)).toEqual(identity);
    expect(await switchAccess(identity)).toBe("user");
    expect(await switchAccess({ ...identity, issuer: issuer + "/old" })).toBeNull();
    expect(await switchAccess({ issuer, subject: "subject-2" })).toBe("superadmin");
    let cookie = await login(true);
    expect((await request("GET", "/api/v1/users?role=superadmin", { cookie })).body.items).toMatchObject([
      { id: other.id, role: "superadmin" },
    ]);
    for (const path of [
      "audit",
      "api-keys",
      "webhooks",
      "updates",
      "system-email",
      "email-accounts",
      "switcher/settings",
    ])
      expect((await request("GET", "/api/v1/" + path, { cookie })).status, path).toBe(403);
    const change = (id: string, body: unknown) => request("PATCH", "/api/v1/users/" + id, { cookie, body });
    expect((await change(admin.id, { role: "superadmin" })).status).toBe(403);
    expect((await change(other.id, { isActive: false })).status).toBe(403);
    const team = await createTeam();
    const membership = "/api/v1/teams/" + team.id + "/members/" + other.id;
    expect((await request("PUT", membership, { cookie, body: { role: "lead" } })).status).toBe(403);
    expect((await request("POST", "/api/v1/users/" + other.id + "/revoke-sessions", { cookie })).status).toBe(
      403,
    );
    expect(
      (
        await request("POST", "/api/v1/users", {
          cookie,
          body: { name: "No", email: "no@example.org", role: "superadmin" },
        })
      ).status,
    ).toBe(403);
    claims = { sub: "subject-2" };
    cookie = await login(true);
    expect((await request("GET", "/api/v1/me", { cookie })).body.user.role).toBe("superadmin");
    expect((await request("GET", "/api/v1/audit", { cookie })).status).toBe(200);
    expect((await request("PUT", membership, { cookie, body: { role: "lead" } })).status).toBe(200);
    expect((await change(other.id, { role: "admin" })).status).toBe(403);
    expect((await change(admin.id, { isActive: false })).status).toBe(200);
    expect(await switchAccess(identity)).toBeNull();
    expect(await switchIdentity(admin.id)).toBeNull();
    await db.update(users).set({ isActive: true }).where(eq(users.id, admin.id));
    await apply({ policy: local(), links: links.map(({ userId, subject }) => ({ userId, subject })) });
    expect(await switchAccess({ issuer, subject: "subject-2" })).toBe("user");
    expect((await request("GET", "/api/v1/me", { cookie })).status).toBe(401);
  });

  it("lets a paired Hub recheck expired groups without restoring a CRM session or privileges", async () => {
    const owner = await createUser({ role: "admin" });
    const identity = { issuer, subject: "subject-1" };
    await apply({
      policy: {
        ...local(),
        mode: "groups",
        claim: "groups",
        roles: [{ group: "/owners", role: "superadmin" }],
        teams: [],
      },
      links: [{ userId: owner.id, subject: identity.subject }],
    });
    claims = { groups: ["/owners"] };
    const cookie = await login(true);
    const hub = "https://hub.example.org";
    const origin = "https://crm.example.org";
    const random = () => randomBytes(32).toString("base64url");
    const links = switcher(getPool(), { app: "crm", hub, origin, issuer, key: random() }, switchAccess);
    const code = (await links.change(identity, { action: "offer" }))?.code;
    const confirm = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ ok: true }));
    const paired = await links.receive(hub, origin, {
      action: "connect",
      code,
      identity,
      until: Date.now() + 60000,
      proof: random(),
    });
    confirm.mockRestore();
    if (!paired?.token) throw new Error("Missing pairing");
    const check = () => links.receive(hub, origin, { action: "check", token: paired.token, identity });
    expect((await request("POST", "/api/auth/sign-out", { cookie, body: {} })).status).toBe(200);
    expect(await check()).toEqual({ ok: true });
    await getDb()
      .update(staffLinks)
      .set({ validUntil: new Date(1) });
    const hash = createHmac("sha256", paired.token)
      .update(JSON.stringify(["switcher-group", issuer, identity.subject, "/owners"]))
      .digest("base64url");
    expect(await check()).toEqual({ keycloakGroupHashes: [hash] });
    expect(await switchAccess(identity)).toBeNull();
    expect(await links.change(identity, { action: "disconnect" })).toBeNull();
    expect((await request("GET", "/api/v1/me", { cookie })).status).toBe(401);
    expect(await links.status()).toEqual([{ id: "hub", origin: hub, connected: true }]);
    claims = { groups: [] };
    await login(false);
    expect(await check()).toEqual({ ok: false });
  });

  it("requires fresh verified group claims to list CRM and grant superadmin rights", async () => {
    const admin = await createUser({ role: "admin" });
    const other = await createUser({ role: "admin" });
    const identity = { issuer, subject: "subject-1" };
    await apply({
      policy: {
        ...local(),
        mode: "groups",
        claim: "groups",
        roles: [
          { group: "owners", role: "superadmin" },
          { group: "admins", role: "admin" },
        ],
        teams: [],
      },
      links: [
        { userId: admin.id, subject: identity.subject },
        { userId: other.id, subject: "subject-2" },
      ],
    });
    expect(await switchAccess(identity)).toBeNull();
    claims = { groups: ["owners", "admins"] };
    const cookie = await login(true);
    expect((await request("GET", "/api/v1/me", { cookie })).body.user.role).toBe("superadmin");
    await getDb().delete(sessions);
    expect(await switchAccess(identity)).toBe("superadmin");
    await getDb()
      .update(staffLinks)
      .set({ validUntil: new Date(1) });
    expect(await switchAccess(identity)).toBeNull();
    claims = { groups: [] };
    await login(false);
    expect(await switchAccess(identity)).toBeNull();
    expect(await staffAccess(getDb(), admin.id)).toBeNull();
    claims = { sub: "subject-2", groups: ["admins"] };
    const otherCookie = await login(true);
    const edit = () =>
      request("PATCH", "/api/v1/users/" + admin.id, { cookie: otherCookie, body: { name: "Changed" } });
    expect((await edit()).status).toBe(403);
    claims = { groups: ["admins"] };
    await login(true);
    expect((await edit()).status).toBe(200);
    expect(await switchAccess(identity)).toBe("user");
  });

  it("rejects invalid signatures, issuer, audience, nonce, stale tokens and browser replay", async () => {
    const admin = await createUser({ role: "admin" });
    await apply({ policy: local(), links: [{ userId: admin.id, subject: "subject-1" }] });
    for (const override of [
      { iss: "https://other.example.org" },
      { aud: "other" },
      { aud: ["crm", "other"] },
      { iat: Math.floor(Date.now() / 1000) + 3600 },
      { azp: "other" },
      { nonce: "other" },
      { iat: 1 },
      { exp: 1 },
    ]) {
      claims = override;
      await login(false);
    }
    claims = {};
    badSignature = true;
    await login(false);
    badSignature = false;
    expect(
      (
        await request("POST", "/api/auth/sign-in/social", {
          headers: ORIGIN,
          body: { provider: "oidc", callbackURL: "https://other.example.org" },
        })
      ).status,
    ).toBe(403);
    const { path, cookie } = await begin();
    expect((await request("GET", path)).headers.get("location")).toContain("access_denied");
    expect((await request("GET", path, { cookie })).headers.get("location")).toBe(
      ORIGIN.origin + "/contacts",
    );
    expect((await request("GET", path, { cookie })).headers.get("location")).toContain("access_denied");
    expect(await getDb().select().from(sessions)).toHaveLength(1);
    const signInCookie = await login(true);
    const tokenOnly = signInCookie.split("; ").find((value) => value.startsWith("crm.session_token="));
    expect(tokenOnly).toBeTruthy();
    expect((await request("GET", "/api/v1/me", { cookie: tokenOnly })).status).toBe(200);
    for (const session of await getDb().select().from(sessions)) {
      expect(session.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 600000);
    }
  });

  it("preserves active, disabled and unassigned accounts and invalidates old sessions and grants on cutover and rollback", async () => {
    const db = getDb();
    const team = await createTeam();
    const admin = await createUser({
      role: "admin",
      password: "legacy-password",
      teams: [{ id: team.id, role: "lead" }],
    });
    const old = await signIn(admin.email, "legacy-password");
    const disabled = await createUser();
    const unknown = await createUser();
    await db.update(users).set({ isActive: false }).where(eq(users.id, disabled.id));
    const key = await createApiKey();
    const [contact] = await db
      .insert(contacts)
      .values({ ownerId: admin.id, firstName: "Example" })
      .returning();
    await db.insert(objectGrants).values({
      entityType: "contact",
      entityId: contact!.id,
      principalType: "user",
      principalId: unknown.id,
      level: "read",
    });
    await db
      .insert(invitations)
      .values({ userId: unknown.id, tokenHash: sha256("example"), expiresAt: new Date(Date.now() + 60000) });
    await db.insert(hubGrants).values({
      userId: admin.id,
      crmOrigin: ORIGIN.origin,
      hubOrigin: "https://hub.example.org",
      challenge: "test",
      codeHash: "example",
      expiresAt: new Date(Date.now() + 60000),
    });
    const input = {
      policy: local(),
      links: [
        { userId: admin.id, subject: "subject-1" },
        { userId: disabled.id, subject: "disabled" },
      ],
      unassigned: [unknown.id],
    };
    const { review } = await cli(["plan"], input);
    expect((await request("GET", "/api/v1/me", { cookie: old })).status).toBe(200);
    await cli(["apply", "--review", review], { ...input, links: [...input.links].reverse() }, 1);
    await cli(["plan"], { ...input, links: input.links.map((link) => ({ ...link, subject: "same" })) }, 1);
    const { revision } = await apply(input);
    expect((await request("GET", "/api/v1/me", { cookie: old })).status).toBe(401);
    expect((await db.select().from(hubGrants))[0]?.revokedAt).toBeTruthy();
    expect((await db.select().from(invitations))[0]?.revokedAt).toBeTruthy();
    expect((await db.select().from(objectGrants))[0]).toMatchObject({
      principalId: unknown.id,
      entityId: contact!.id,
    });
    expect(await principalForApiKey(db, key.token)).toMatchObject({ id: key.principal.id });
    claims = { sub: "disabled" };
    await login(false);
    const [blocked] = await db.select().from(auditLog).where(eq(auditLog.action, "sign_in.blocked"));
    expect(blocked?.subjectUserId).toBe(disabled.id);
    claims = { sub: "unknown", email: unknown.email };
    await login(false);
    claims = {};
    const current = await login(true);
    expect((await request("GET", "/api/v1/me", { cookie: current })).body.user.id).toBe(admin.id);
    await cli(["rollback", "--revision", revision]);
    expect((await request("GET", "/api/v1/me", { cookie: current })).status).toBe(401);
    expect(
      (await request("GET", "/api/v1/me", { cookie: await signIn(admin.email, "legacy-password") })).status,
    ).toBe(200);
    expect((await db.select().from(contacts))[0]?.ownerId).toBe(admin.id);
    expect((await db.select().from(teamMembers))[0]).toMatchObject({ userId: admin.id, role: "lead" });
    expect((await db.select().from(users).where(eq(users.id, disabled.id)))[0]?.isActive).toBe(false);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "staff.rollback"))).toHaveLength(1);
  });

  it("rehearses replacement and rollback, refusing stale callbacks, provider mismatch and reassigned subjects", async () => {
    const db = getDb();
    const admin = await createUser({ role: "admin" });
    const other = await createUser({ role: "admin" });
    const links = [
      { userId: admin.id, subject: "subject-1" },
      { userId: other.id, subject: "subject-2" },
    ];
    // An issuerless legacy account cannot reserve a subject across providers.
    await db.insert(accounts).values({ providerId: "oidc", accountId: "replacement-id", userId: other.id });
    const original = await apply({ policy: local(), links });
    await cli(
      ["plan"],
      { policy: local(), links: links.map((link, index) => ({ ...link, userId: links[1 - index]!.userId })) },
      1,
    );
    const cookie = await login(true);
    const pending = await begin();
    const previousIssuer = issuer;
    issuer = issuer + "/replacement";
    process.env.OIDC_ISSUER = issuer;
    resetConfigForTests();
    expect((await request("GET", "/api/v1/auth-config")).body).toMatchObject({
      passwordLogin: false,
      sso: { enabled: false },
    });
    expect((await request("GET", "/api/v1/me", { cookie })).status).toBe(401);
    const { revision } = await apply({
      policy: local(),
      links: [{ userId: admin.id, subject: "replacement-id" }],
      unassigned: [other.id],
    });
    expect(
      (await request("GET", pending.path, { cookie: pending.cookie })).headers.get("location"),
    ).toContain("access_denied");
    await login(false);
    claims = { sub: "replacement-id" };
    const replacement = await login(true);
    expect((await request("GET", "/api/v1/me", { cookie: replacement })).body.user.id).toBe(admin.id);
    await cli(["rollback", "--revision", revision], {}, 1);
    issuer = previousIssuer;
    process.env.OIDC_ISSUER = issuer;
    resetConfigForTests();
    expect((await cli(["rollback", "--revision", revision])).revision).toBe(original.revision);
    expect(await db.select().from(sessions)).toHaveLength(0);
    await login(false);
    claims = {};
    await login(true);
  });

  it("links only a new external account without resetting anyone else's access", async () => {
    const admin = await createUser({ role: "admin" });
    const { revision } = await apply({
      policy: local(),
      links: [{ userId: admin.id, subject: "subject-1" }],
    });
    const cookie = await login(true);
    const previous = await grant(admin.id);
    const setup = await request("GET", "/api/v1/onboarding", { cookie });
    expect(setup.body.provider).toEqual({ revision, issuer, clientId: "crm" });
    const invite = (subject: string, email: string, policy = revision) =>
      request("POST", "/api/v1/users", {
        cookie,
        body: {
          name: "Invited",
          role: "viewer",
          email,
          identity: { subject, revision: policy },
        },
      });
    expect((await invite("new-id", "other@example.org", randomUUID())).status).toBe(409);
    expect((await invite("subject-1", "other@example.org")).status).toBe(422);
    const created = await invite("new-id", "new@example.org");
    expect(created.body.user.hasSso).toBe(true);
    expect(await cli(["status"])).toMatchObject({
      people: expect.arrayContaining([
        expect.objectContaining({ id: created.body.user.id, subject: "new-id" }),
      ]),
    });
    expect((await invite("new-id", "other@example.org")).status).toBe(422);
    expect(await getDb().select().from(users)).toHaveLength(2);
    claims = { sub: "wrong-id", email: "new@example.org" };
    await login(false);
    claims = { sub: "new-id", email: "new@example.org" };
    const viewer = await login(true);
    const me = await request("GET", "/api/v1/me", { cookie: viewer });
    expect(me.body.user).toMatchObject({ id: created.body.user.id, role: "viewer" });
    expect((await request("GET", "/api/v1/onboarding", { cookie: viewer })).status).toBe(403);
    expect((await request("GET", "/api/v1/onboarding", { cookie })).body.staff).toBe(true);
    expect((await lookupAccess(previous.access_token)).id).toBe(admin.id);
  });

  it("keeps local invitations closed until an operator links the administrator-assigned role and team", async () => {
    const team = await createTeam();
    const admin = await createUser({ role: "admin" });
    const adminLink = { userId: admin.id, subject: "subject-1" };
    await apply({ policy: local(), links: [adminLink] });
    const cookie = await login(true);
    const invited = await request("POST", "/api/v1/users", {
      cookie,
      body: {
        name: "Invited",
        email: "invite@example.org",
        role: "viewer",
        teams: [{ id: team.id, lead: true }],
      },
    });
    expect(invited.status).toBe(200);
    const token = new URL(invited.body.invitationUrl).pathname.split("/").at(-1);
    expect(
      (
        await request("POST", "/api/v1/invitations/" + token + "/accept", {
          body: { password: "legacy-password" },
        })
      ).status,
    ).toBe(409);
    claims = { sub: "invited-id", email: "invite@example.org" };
    await login(false);
    await apply({
      policy: local(),
      links: [adminLink, { userId: invited.body.user.id, subject: "invited-id" }],
    });
    const me = await request("GET", "/api/v1/me", { cookie: await login(true) });
    expect(me.body.user).toMatchObject({ id: invited.body.user.id, role: "viewer" });
    expect(me.body.teams).toEqual([{ id: team.id, name: team.name, role: "lead" }]);
    expect(me.body.security.oidc).toBe("local");
  });

  it("allows a directory administrator to disable the former local administrator", async () => {
    const former = await createUser({ role: "admin" });
    const current = await createUser({ role: "member" });
    const policy = {
      ...local(),
      mode: "groups",
      claim: "groups",
      roles: [{ group: "admins", role: "admin" }],
      teams: [],
    };
    const links = [
      { userId: current.id, subject: "subject-1" },
      { userId: former.id, subject: "former" },
    ];
    await apply({ policy, links });
    claims = { groups: ["admins"] };
    const cookie = await login(true);
    expect(
      (await request("PATCH", "/api/v1/users/" + former.id, { cookie, body: { isActive: false } })).status,
    ).toBe(200);
    expect(
      (await request("PATCH", "/api/v1/users/" + current.id, { cookie, body: { isActive: false } })).status,
    ).toBe(409);
    await apply({ policy, links });
    claims = { groups: ["admins"], sub: "former" };
    await login(false);
    await cli(["plan"], { policy: local(), links }, 1);
  });

  it("denies missing or expired groups without falling back to local admin and revokes an existing session on removal", async () => {
    const db = getDb();
    const localTeam = await createTeam(),
      directoryTeam = await createTeam();
    const admin = await createUser({ role: "admin", teams: [{ id: localTeam.id, role: "lead" }] });
    const policy = {
      ...local(),
      mode: "groups",
      claim: "groups",
      roles: [
        { group: "admins", role: "admin" },
        { group: "staff", role: "member" },
      ],
      teams: [{ group: "staff", teamId: directoryTeam.id, role: "member" }],
    };
    await apply({ policy, links: [{ userId: admin.id, subject: "subject-1" }] });
    await login(false);
    claims = { groups: ["staff"] };
    const cookie = await login(true);
    const me = await request("GET", "/api/v1/me", { cookie });
    expect(me.body.user.role).toBe("member");
    expect(me.body.security.oidc).toBe("groups");
    expect(me.body.teams).toEqual([{ id: directoryTeam.id, name: directoryTeam.name, role: "member" }]);
    const verifier = "abcdefgh".repeat(8),
      hubOrigin = "https://hub.example.org";
    await db.insert(hubGrants).values({
      userId: admin.id,
      crmOrigin: ORIGIN.origin,
      hubOrigin,
      challenge: createHash("sha256").update(verifier).digest("base64url"),
      codeHash: sha256("test-code"),
      expiresAt: new Date(Date.now() + 60000),
    });
    const tokens = await issueTokens({
      client_id: "meldgrove-hub",
      grant_type: "authorization_code",
      code: "test-code",
      code_verifier: verifier,
      redirect_uri: callback(hubOrigin),
    });
    expect(await lookupAccess(tokens!.access_token)).toMatchObject({
      role: "member",
      teamIds: [directoryTeam.id],
      leadTeamIds: [],
    });
    outage = true;
    expect(
      (await request("POST", "/api/auth/sign-in/social", { headers: ORIGIN, body: { provider: "oidc" } }))
        .status,
    ).toBe(403);
    expect((await request("GET", "/api/v1/me", { cookie })).body.user.role).toBe("member");
    await db.update(staffLinks).set({ validUntil: new Date(1) });
    await expect(lookupAccess(tokens!.access_token)).rejects.toMatchObject({ status: 403 });
    expect(
      await issueTokens({
        client_id: "meldgrove-hub",
        grant_type: "refresh_token",
        refresh_token: tokens!.refresh_token,
      }),
    ).toBeNull();
    outage = false;
    expect(await staffAccess(db, admin.id)).toBeNull();
    expect((await request("GET", "/api/v1/me", { cookie })).status).toBe(401);
    const active = await login(true);
    claims = { groups: [] };
    await login(false);
    expect((await request("GET", "/api/v1/me", { cookie: active })).status).toBe(401);
  });
});

const native = () => ({
  policy: {
    ...local(),
    mode: "groups",
    native: true,
    claim: "groups",
    roles: [{ group: "staff", role: "member" }],
    teams: [] as { group: string; teamId: string; role: string }[],
  },
  bootstrap: { subject: "subject-1", name: "Operator", email: "admin@example.org", superadmin: true },
  links: [],
});

function signedLogout(extra: Record<string, unknown> = {}, typ = "logout+jwt") {
  const payload = {
    iss: issuer,
    aud: "crm",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 120,
    jti: randomUUID(),
    events: { "http://schemas.openid.net/event/backchannel-logout": {} },
    ...extra,
  };
  const raw = encode({ alg, typ, kid: signingKid() }) + "." + encode(payload);
  return raw + "." + signature(raw).toString("base64url");
}

async function logout(token: string) {
  const response = await createApp().request("/api/auth/backchannel-logout", {
    method: "POST",
    body: new URLSearchParams({ logout_token: token }),
  });
  return response.status;
}

async function grant(userId: string) {
  const code = randomUUID();
  const verifier = "abcdefgh".repeat(8),
    hubOrigin = "https://hub.example.org";
  await getDb()
    .insert(hubGrants)
    .values({
      userId,
      crmOrigin: config().APP_URL,
      hubOrigin,
      challenge: createHash("sha256").update(verifier).digest("base64url"),
      codeHash: sha256(code),
      expiresAt: new Date(Date.now() + 60_000),
    });
  const result = await issueTokens({
    client_id: "meldgrove-hub",
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: callback(hubOrigin),
  });
  expect(result).not.toBeNull();
  return result!;
}

const me = (cookie: string) => request("GET", "/api/v1/me", { cookie });

describe("native IAM", () => {
  beforeEach(async () => {
    process.env.IAM_NATIVE = "1";
    resetConfigForTests();
    claims = {
      sid: "browser-1",
      auth_time: Math.floor(Date.now() / 1000),
      mg_rev: "v1",
      mg_protected: true,
      groups: [],
      name: "Staff",
    };
  });

  it("signs in and out when IAM signs with another accepted algorithm, and refuses others", async () => {
    await apply(native());
    alg = "ES256";
    const cookie = await login(true);
    alg = "RS384";
    await login(false);
    expect(await logout(signedLogout({ sub: "subject-1", sid: "browser-1" }))).toBe(400);
    alg = "ES256";
    expect(await logout(signedLogout({ sub: "subject-1", sid: "browser-1" }))).toBe(200);
    expect((await me(cookie)).status).toBe(401);
  });

  it("refuses privileged sessions without protected recovery", async () => {
    await apply(native());
    claims.mg_protected = false;
    await login(false);
    claims.mg_protected = true;
    statusOverride = { protected: false };
    await login(false);
  });

  it("locks legacy credentials, pins the native policy and refuses implicit migration", async () => {
    expect((await request("GET", "/api/v1/auth-config")).body).toMatchObject({
      passwordLogin: false,
      needsSetup: false,
    });
    expect(
      (await request("POST", "/api/auth/passkey/generate-authenticate-options", { headers: ORIGIN })).status,
    ).toBe(403);
    expect((await request("POST", "/api/auth/sign-in/email", { headers: ORIGIN, body: {} })).status).toBe(
      403,
    );
    await cli(["plan"], { ...native(), policy: local() }, 1);
    for (const override of [
      { roles: [{ group: "staff", role: "admin" }] },
      { roles: [{ group: "staff", role: "superadmin" }] },
      { claim: "other" },
      { maxAgeSeconds: 601 },
      { native: undefined },
    ])
      await cli(["plan"], { ...native(), policy: { ...native().policy, ...override } }, 1);
    await getDb().insert(users).values({ email: "legacy@example.org", name: "Legacy", role: "admin" });
    await cli(["plan"], native(), 1);
    await getDb().delete(users);
    await apply(native());
    const cookie = await login(true);
    expect((await me(cookie)).body.user.role).toBe("superadmin");
    expect(clientAuth?.get("client_secret")).toBe("example");
    expect(clientAuth?.get("client_id")).toBe("crm");
    expect(clientAuth?.get("code_verifier")).toBeTruthy();
    expect(checked).toEqual([
      { client_id: "crm", client_secret: "example", sub: "subject-1", sid: "browser-1" },
    ]);
    delete process.env.IAM_NATIVE;
    resetConfigForTests();
    expect((await me(cookie)).status).toBe(401);
    expect((await request("GET", "/api/v1/auth-config")).body.sso.enabled).toBe(false);
  });

  it("provisions ordinary group access only, never takes over by email or remaps a disabled person", async () => {
    const team = await createTeam();
    const policy = native();
    policy.policy.teams.push({ group: "leads", teamId: team.id, role: "lead" });
    await apply(policy);
    claims = {
      ...claims,
      sub: "new-person",
      groups: ["staff", "superadmin", "leads"],
      email: "ADMIN@example.org",
    };
    await login(false);
    claims = { ...claims, email: "staff@example.org", groups: ["admin"] };
    await login(false);
    claims = { ...claims, groups: ["staff", "superadmin", "leads"] };
    const result = await me(await login(true));
    expect(result.body.user).toMatchObject({ name: "Staff", role: "member" });
    expect(result.body.teams).toEqual([{ id: team.id, name: team.name, role: "lead" }]);
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, result.body.user.id));
    claims = { ...claims, email: "another@example.org" };
    await login(false);
    expect(await getDb().select().from(users)).toHaveLength(2);
  });

  it("requires a fresh active snapshot, complete claims and a hard auth_time deadline", async () => {
    await apply(native());
    const now = Math.floor(Date.now() / 1000);
    const original = claims;
    for (const extra of [
      { sid: "" },
      { mg_rev: "" },
      { auth_time: undefined },
      { auth_time: now - 43200 },
      { auth_time: now + 60 },
      { groups: "staff" },
    ]) {
      claims = { ...original, ...extra };
      await login(false);
    }
    claims = { ...original, auth_time: now - 40000, exp: now + 20 };
    for (const extra of [{ active: false }, { sub: "another" }, { groups: ["other"] }, { revision: "v2" }]) {
      statusOverride = extra;
      await login(false);
    }
    statusOverride = {};
    const cookie = await login(true);
    const [session] = await getDb().select().from(sessions);
    expect(session?.expiresAt.getTime()).toBe((now + 3200) * 1000);
    expect((await me(cookie)).status).toBe(200);
    expect(session?.nativeLogoutUrl).not.toContain("id_token_hint");
    const result = await request("POST", "/api/auth/sign-out", { cookie, body: {} });
    expect(result.status).toBe(200);
    const url = new URL(result.body.url);
    expect(url.origin + url.pathname).toBe(issuer + "/logout");
    expect(url.searchParams.get("id_token_hint")).toBeTruthy();
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(ORIGIN.origin + "/login");
    expect((await me(cookie)).status).toBe(401);
  });

  it("refreshes each browser separately and blocks sessions, grants and switching after the last check expires", async () => {
    await apply(native());
    const db = getDb();
    const first = await login(true);
    const meId = (await me(first)).body.user.id;
    const tokens = await grant(meId);
    const expired = new Date(1);
    await db.update(sessions).set({ nativeValidUntil: expired });
    claims.sid = "browser-2";
    const second = await login(true);
    outage = true;
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
    outage = false;
    expect((await me(first)).status).toBe(200);
    expect(checked.at(-1)?.sid).toBe("browser-1");
    await db.update(staffLinks).set({ validUntil: expired });
    outage = true;
    expect((await me(second)).status).toBe(401);
    expect((await db.select().from(staffLinks))[0]?.validUntil).toEqual(expired);
    outage = false;
    statusOverride = { revision: "v2" };
    expect((await me(first)).status).toBe(401);
    expect(await switchIdentity(meId)).toBeNull();
    await expect(lookupAccess(tokens.access_token)).rejects.toMatchObject({ status: 403 });
    expect(checked.at(-1)).not.toHaveProperty("sid");
    expect(
      await issueTokens({
        client_id: "meldgrove-hub",
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      }),
    ).toBeNull();
    claims.mg_rev = "v2";
    const latest = await login(true);
    expect((await me(second)).status).toBe(401);
    expect((await me(latest)).status).toBe(200);
  });

  it("refuses a lost group even if IAM repeated the old revision", async () => {
    await apply(native());
    claims = { ...claims, sub: "staff-1", email: "staff@example.org", groups: ["staff", "team"] };
    const cookie = await login(true);
    const userId = (await me(cookie)).body.user.id;
    const tokens = await grant(userId);
    await getDb()
      .update(staffLinks)
      .set({ validUntil: new Date(1) });
    statusOverride = { groups: ["staff"] };
    expect((await me(cookie)).status).toBe(401);
    expect(await switchAccess({ issuer, subject: "staff-1" })).toBeNull();
    await expect(lookupAccess(tokens.access_token)).rejects.toMatchObject({ status: 403 });
    claims.groups = ["staff"];
    const updated = await login(true);
    expect((await me(updated)).status).toBe(200);
    expect((await me(cookie)).status).toBe(401);
    expect((await getDb().select().from(hubGrants))[0]?.revokedAt).toBeTruthy();
  });

  it("requires a local grant for administrators and keeps a superadmin protected", async () => {
    await apply(native());
    const admin = await login(true);
    const { id } = (await me(admin)).body.user;
    const person = {
      ...claims,
      sub: "member-1",
      sid: "member-browser",
      email: "member@example.org",
      groups: ["staff"],
    };
    claims = person;
    const member = await login(true);
    const userId = (await me(member)).body.user.id;
    expect(
      (await request("PATCH", "/api/v1/users/" + userId, { cookie: admin, body: { role: "admin" } })).status,
    ).toBe(200);
    expect((await me(member)).status).toBe(401);
    const promoted = await login(true);
    expect((await me(promoted)).body.user.role).toBe("admin");
    expect(
      (await request("PATCH", "/api/v1/users/" + id, { cookie: promoted, body: { isActive: false } })).status,
    ).toBe(403);
    expect(
      (await request("PATCH", "/api/v1/users/" + userId, { cookie: admin, body: { role: "member" } })).status,
    ).toBe(200);
    expect((await me(promoted)).status).toBe(401);
    expect((await me(await login(true))).body.user.role).toBe("member");
  });

  it("scopes signed logout to one browser, deduplicates replay and revokes personal access on sub-only events", async () => {
    await apply(native());
    const db = getDb();
    const first = await login(true);
    const person = (await me(first)).body.user.id;
    const tokens = await grant(person);
    const service = await createApiKey();
    claims.sid = "browser-2";
    const second = await login(true);
    expect(await logout(signedLogout({ sub: "another", sid: "browser-1" }))).toBe(200);
    expect((await me(first)).status).toBe(200);
    expect(await logout(signedLogout({ sub: "subject-1", sid: "browser-1" }))).toBe(200);
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
    expect((await lookupAccess(tokens.access_token)).id).toBe(person);
    // A callback that raced logout cannot bind a new session to the ended sid.
    claims.sid = "browser-1";
    await login(false);
    claims.sid = "browser-2";
    const disabled = signedLogout({ sub: "subject-1" });
    expect(await logout(disabled)).toBe(200);
    expect((await me(second)).status).toBe(401);
    expect((await db.select().from(hubGrants))[0]?.revokedAt).toBeTruthy();
    await expect(lookupAccess(tokens.access_token)).rejects.toMatchObject({ status: 403 });
    expect(await principalForApiKey(db, service.token)).toMatchObject({ id: service.principal.id });
    const replacement = await login(true);
    expect(await logout(disabled)).toBe(200);
    expect((await me(replacement)).status).toBe(200);
  });

  it("rejects malformed, stale, cross-client and unsigned or forged logout", async () => {
    await apply(native());
    const cookie = await login(true);
    for (const extra of [
      { sub: undefined },
      { sub: undefined, sid: "browser-1" },
      { exp: undefined },
      { iss: issuer + "/other" },
      { aud: "other" },
      { events: {} },
      { nonce: "n" },
      { iat: 1 },
      { iat: Math.floor(Date.now() / 1000) + 60 },
      { exp: 1 },
      { jti: "" },
      { sid: "" },
    ])
      expect(await logout(signedLogout({ sub: "subject-1", ...extra }))).toBe(400);
    expect(await logout(signedLogout({ sub: "subject-1" }, "JWT"))).toBe(400);
    expect(await logout(signedLogout({ sub: "subject-1" }) + "x")).toBe(400);
    expect(await logout("unsigned")).toBe(400);
    expect((await me(cookie)).status).toBe(200);
  });

  it("requires a fresh passkey for sensitive writes and binds the challenge to the original user", async () => {
    await apply(native());
    claims.auth_time = Math.floor(Date.now() / 1000) - 301;
    const cookie = await login(true);
    const change = () => request("POST", "/api/v1/teams", { cookie, body: { name: "Sample" } });
    expect((await change()).body.error.code).toBe("reauth_required");
    const challenge = async () => {
      const response = await createApp().request("/api/auth/sign-in/social", {
        method: "POST",
        headers: { ...ORIGIN, cookie },
        body: new URLSearchParams({ provider: "oidc", fresh: "1" }),
      });
      expect(response.status, await response.text()).toBe(302);
      const params = new URL(response.headers.get("location")!).searchParams;
      expect(params.get("prompt")).toBe("login");
      expect(params.get("max_age")).toBe("0");
      nonce = params.get("nonce")!;
      return request("GET", "/api/auth/callback/oidc?code=example&state=" + params.get("state"), {
        cookie: cookies(response.headers),
      });
    };
    claims = {
      ...claims,
      auth_time: Math.floor(Date.now() / 1000),
      sub: "other",
      email: "other@example.org",
      groups: ["staff"],
    };
    expect((await challenge()).headers.get("location")).toContain("access_denied");
    claims.sub = "subject-1";
    const renewed = await challenge();
    expect(renewed.headers.get("location")).toBe(ORIGIN.origin + "/");
    expect(
      (await request("POST", "/api/v1/teams", { cookie: cookies(renewed.headers), body: { name: "Sample" } }))
        .status,
    ).toBe(200);
  });
});

describe("bundled ZITADEL", () => {
  const login = "https://login.example.org";
  const iam = "https://iam.example.org";
  const subject = "123";
  const sid = "456";
  const document = () => ({
    ...native(),
    policy: { ...native().policy, issuer: login },
    bootstrap: { ...native().bootstrap, subject },
  });

  beforeEach(({ onTestFinished }) => {
    vi.stubEnv("APP_URL", "https://crm.example.org");
    vi.stubEnv("IAM_NATIVE", "1");
    vi.stubEnv("IAM_BUNDLED", "1");
    vi.stubEnv("IAM_ORIGIN", iam);
    vi.stubEnv("IAM_ZITADEL_TOKEN", "b".repeat(64));
    vi.stubEnv("OIDC_ISSUER", login);
    resetConfigForTests();
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      resetConfigForTests();
    });
  });

  it("only bootstraps on an empty installation and pins all three origins and the client", async () => {
    const db = getDb();
    await db.delete(staffPolicies);
    await db.insert(users).values({ email: "legacy@example.org", name: "Legacy", role: "admin" });
    await cli(["plan"], document(), 1);
    await db.delete(users);
    await cli(["plan"], { ...document(), bootstrap: native().bootstrap }, 1);
    const { review } = await cli(["plan"], document());
    vi.stubEnv("IAM_ORIGIN", "https://other.example.org");
    resetConfigForTests();
    await cli(["apply", "--review", review], document(), 1);
    vi.stubEnv("IAM_ORIGIN", iam);
    resetConfigForTests();
    await apply(document());
    const [user] = await db.select().from(users);
    const update = { policy: document().policy, links: [{ userId: user!.id, subject }] };
    await cli(["plan"], update);
    for (const field of ["IAM_ORIGIN", "OIDC_ISSUER", "APP_URL", "OIDC_CLIENT_ID"]) {
      const previous = process.env[field]!;
      vi.stubEnv(field, "https://other.example.org");
      resetConfigForTests();
      await cli(
        ["plan"],
        {
          ...update,
          policy: { ...update.policy, issuer: config().OIDC_ISSUER, clientId: config().OIDC_CLIENT_ID },
        },
        1,
      );
      vi.stubEnv(field, previous);
    }
    vi.stubEnv("IAM_BUNDLED", "0");
    vi.stubEnv("IAM_ZITADEL_TOKEN", "");
    vi.stubEnv("IAM_ORIGIN", "");
    resetConfigForTests();
    await cli(["plan"], update, 1);
  });

  it("accepts only signed browser logout and invalidates personal grants on a changed revision", async () => {
    const db = getDb();
    await db.delete(staffPolicies);
    const { revision } = await apply(document());
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: login, sub: subject, sid, iat: now, auth_time: now - 120, exp: now + 3600 };
    let version = "123:0";
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: URL | string, init?: RequestInit) => {
      if (String(url) === login + "/.well-known/openid-configuration")
        return Response.json({
          issuer: login,
          authorization_endpoint: login + "/authorize",
          token_endpoint: login + "/token",
          end_session_endpoint: login + "/logout",
          jwks_uri: login + "/keys",
        });
      if (String(url) === login + "/keys")
        return Response.json({
          keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "staff", alg: "RS256", use: "sig" }],
        });
      if (String(url) !== iam + "/api/v1/bundled/status") throw Error("Unexpected request");
      requests.push(String(init?.body));
      return Response.json({
        active: true,
        issuer: login,
        client_id: "crm",
        sub: subject,
        revision: version,
        groups: [],
        protected: true,
      });
    });
    const signIn = () => db.transaction((tx) => confirmStaffIdentity(tx, revision, claims));
    const account = await signIn();
    expect(account?.expiresAt.getTime()).toBe((claims.auth_time + 43200) * 1000);
    const userId = account!.userId;
    const tokens = await grant(userId);
    await db.insert(sessions).values(
      [sid, "789"].map((nativeSid) => ({
        userId,
        staffRevision: revision,
        nativeSid,
        token: randomUUID(),
        expiresAt: account!.expiresAt,
        nativeValidUntil: account!.validUntil,
      })),
    );
    const event = { iat: Math.floor(Date.now() / 1000) + 3, iss: login, sub: subject, sid, exp: now + 3600 };
    for (const extra of [
      { aud: "other" },
      { sid: undefined },
      { sub: "name" },
      { nonce: "a" },
      { events: { "http://schemas.openid.net/event/backchannel-logout": { a: 1 } } },
      { iat: now - 301 },
      { iat: now + 30 },
    ])
      expect(await logout(signedLogout({ ...event, ...extra }, "JWT"))).toBe(400);
    expect(await logout(signedLogout(event, "id_token"))).toBe(400);
    const token = signedLogout(event, "JWT");
    expect(await logout(token + "x")).toBe(400);
    expect(await logout(token)).toBe(200);
    expect(await logout(token)).toBe(200);
    expect(await db.select({ sid: sessions.nativeSid }).from(sessions)).toEqual([{ sid: "789" }]);
    expect((await lookupAccess(tokens.access_token)).id).toBe(userId);
    await db.update(staffLinks).set({ validUntil: new Date(1) });
    version = "123:1";
    await expect(lookupAccess(tokens.access_token)).rejects.toMatchObject({ status: 403 });
    expect(JSON.parse(requests.at(-1)!)).toEqual({ issuer: login, client_id: "crm", sub: subject });
    expect(
      await db.transaction((tx) => confirmStaffIdentity(tx, revision, { ...claims, sid: "999" })),
    ).toBeTruthy();
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(
      await issueTokens({
        client_id: "meldgrove-hub",
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      }),
    ).toBeNull();
  });
});
