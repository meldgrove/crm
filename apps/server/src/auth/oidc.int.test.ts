import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { createApp } from "../http/app";
import {
  accounts,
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
import { resetConfigForTests } from "../config";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../test/helpers";
import { runCli } from "../cli/main";
import { switchAccess, switchIdentity } from "../switch-access";
import { staffAccess } from "./staff";
import { principalForApiKey } from "./api-keys";
import { issueTokens, lookupAccess } from "../modules/hub/service";
import { callback } from "../modules/hub/protocol";
import { sha256 } from "../core/crypto";

const ORIGIN = { origin: "http://localhost:3000" };
const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
let provider: Server;
let issuer: string;
let claims: Record<string, unknown>;
let nonce: string;
let badSignature = false;
let outage = false;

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
          id_token_signing_alg_values_supported: ["RS256"],
        }),
      );
    } else if (path === "/jwks") {
      res.end(
        JSON.stringify({
          keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "staff", alg: "RS256", use: "sig" }],
        }),
      );
    } else if (path === "/token") {
      const now = Math.floor(Date.now() / 1000);
      const data =
        encode({ alg: "RS256", kid: "staff" }) +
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
      const signature = sign("RSA-SHA256", Buffer.from(data + (badSignature ? "x" : "")), key.privateKey);
      res.end(
        JSON.stringify({
          access_token: "access",
          token_type: "Bearer",
          id_token: data + "." + signature.toString("base64url"),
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
  issuer = new URL(issuer).origin;
  process.env.OIDC_ISSUER = issuer;
  resetConfigForTests();
  await resetDatabase();
  claims = {};
  badSignature = false;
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
