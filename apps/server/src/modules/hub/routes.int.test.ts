import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetConfigForTests } from "../../config";
import { getDb } from "../../db/client";
import {
  contacts,
  deals,
  hubGrants,
  hubRefreshTokens,
  hubRequests,
  objectGrants,
  pipelines,
  pipelineStages,
  rateLimitBuckets,
  settings,
  teamMembers,
} from "../../db/schema";
import { createApp } from "../../http/app";
import { iamAnswer, setLink, signInThrough } from "../../test/identity";
import {
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  runTask,
  signIn,
} from "../../test/helpers";

const origin = "https://hub.example.org";
const client_id = "meldgrove-hub";
const redirect_uri = origin + "/api/v1/connections/crm/callback";
const verifier = "A".repeat(43);
const password = "only-used-in-integration-tests";
const search = "/api/v1/hub/contacts/search";
const access = "/api/v1/hub/contacts/access";
const params = {
  client_id,
  redirect_uri,
  response_type: "code",
  scope: "contacts:lookup",
  state: "B".repeat(43),
  code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
};

async function authorize(overrides: Record<string, string> = {}) {
  return request("GET", "/oauth/hub/authorize?" + new URLSearchParams({ ...params, ...overrides }));
}

async function consent(cookie: string, scope = params.scope) {
  const page = await authorize({ scope });
  expect(page.status).toBe(302);
  expect(page.headers.get("cache-control")).toBe("no-store");
  const path = new URL(page.headers.get("location")!, "http://localhost:3000").pathname;
  expect(path).toMatch(/^\/settings\/hub\//);
  const info = await request("GET", "/api/v1/me/hub/consent/" + path.split("/").at(-1), { cookie });
  expect(info.status).toBe(200);
  expect(info.body.hubOrigin).toBe(origin);
  expect(info.body.followUps).toBe(scope !== params.scope);
  return info.body.proof as string;
}

async function decide(cookie: string, proof: string, approve = true, followUps = false) {
  return request("POST", "/api/v1/me/hub/consent", { cookie, body: { proof, approve, followUps } });
}

async function codeFor(cookie: string, scope = params.scope) {
  const result = await decide(cookie, await consent(cookie, scope), true, scope !== params.scope);
  expect(result.status).toBe(200);
  const url = new URL(result.body.redirect);
  expect(url.origin + url.pathname).toBe(redirect_uri);
  expect(url.searchParams.get("state")).toBe(params.state);
  return url.searchParams.get("code")!;
}

async function postForm(path: string, form: Record<string, string>) {
  return createApp().request("/oauth/hub/" + path, {
    method: "POST",
    body: new URLSearchParams({ client_id, ...form }),
  });
}

function exchange(code: string, extra: Record<string, string> = {}) {
  return postForm("token", {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri,
    ...extra,
  });
}

async function connect(cookie: string) {
  const response = await exchange(await codeFor(cookie));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const tokens = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    account: { id: string; name: string };
  };
  expect(tokens).toMatchObject({ scope: "contacts:lookup", token_type: "Bearer", expires_in: 300 });
  return tokens;
}

const refresh = (refresh_token: string) => postForm("token", { grant_type: "refresh_token", refresh_token });
const signInUser = async () => signIn((await createUser({ password })).email, password);
const lookup = (token: string, query = "Brook") => request("POST", search, { token, body: { query } });
describe("personal Hub connection", () => {
  beforeEach(async () => {
    vi.stubEnv("HUB_ORIGIN", origin);
    resetConfigForTests();
    await resetDatabase();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetConfigForTests();
  });

  it("requires explicit approval and limits Hub writes to current owned follow-ups", async () => {
    const db = getDb();
    const user = await createUser({ role: "admin", password });
    const cookie = await signIn(user.email, password);
    const path = "/api/v1/hub/follow-ups";
    const [row] = await db.insert(contacts).values({ ownerId: user.id, lastName: "Brook" }).returning();
    const record = { entityType: "contact", entityId: row!.id };
    const normal = "/api/v1/follow-ups/contact/" + row!.id;
    const value = { action: "Call back", dueDate: "2026-04-05", remind: true };
    await request("PUT", normal, { cookie, body: { revision: null, value } });
    const basic = await connect(cookie);
    expect((await request("GET", path, { token: basic.access_token })).status).toBe(403);
    const scope = "contacts:lookup follow-ups:manage";
    const oldScreen = await request("POST", "/api/v1/me/hub/consent", {
      cookie,
      body: { proof: await consent(cookie, scope), approve: true },
    });
    expect(oldScreen.status).toBe(403);
    const issued = await exchange(await codeFor(cookie, scope));
    const tokens = (await issued.json()) as { refresh_token: string };
    const rotated = (await (await refresh(tokens.refresh_token)).json()) as {
      access_token: string;
      scope: string;
    };
    expect(rotated.scope).toBe(scope);
    const token = rotated.access_token;
    const mine = async () => (await request("GET", path, { token })).body.items;
    const [item] = await mine();
    const body = { ...record, revision: item.revision, dueDate: "2026-04-12" };
    const change = (input: unknown) => request("POST", path, { token, body: input });
    expect((await change({ ...body, action: "Replace" })).status).toBe(422);
    expect((await change(body)).status).toBe(200);
    expect((await change(body)).status).toBe(409);
    expect((await request("GET", normal, { cookie })).body.followUp).toMatchObject({
      ...value,
      dueDate: body.dueDate,
    });
    const current = (await mine())[0];
    const other = await createUser();
    await db.update(contacts).set({ ownerId: other.id });
    expect(await mine()).toEqual([]);
    const done = { ...body, revision: current.revision, dueDate: null };
    expect((await change(done)).status).toBe(404);
    await db.update(contacts).set({ ownerId: user.id });
    expect((await change(done)).status).toBe(200);
    expect(await mine()).toEqual([]);
  });

  it("uses the current person’s shares, teams and role, including for a viewer, and only matches names", async () => {
    const db = getDb();
    const team = await createTeam();
    const alex = await createUser({ name: "Alex", password, teams: [{ id: team.id }] });
    const kim = await createUser({ name: "Kim", password, role: "viewer" });
    const alexCookie = await signIn(alex.email, password);
    const kimCookie = await signIn(kim.email, password);
    const a = await connect(alexCookie);
    const k = await connect(kimCookie);
    expect(a.account).toEqual({ id: alex.id, name: alex.name });
    const [shared, mine, theirs, group] = await db
      .insert(contacts)
      .values([
        {
          firstName: "Robin",
          lastName: "Brook",
          ownerId: alex.id,
          email: "contact@example.org",
          notes: "private",
        },
        { firstName: "André", lastName: "Brook", ownerId: alex.id },
        { firstName: "Kim", lastName: "Brook", ownerId: kim.id },
        { firstName: "Team", lastName: "Brook", teamId: team.id },
        { firstName: "Email", email: "brook@example.org", ownerId: alex.id },
        { lastName: "brook.intake", email: "brook.intake@example.org", ownerId: alex.id, source: "form" },
        { lastName: "brook.legacy@example.org", ownerId: alex.id },
        { lastName: "Brook", ownerId: alex.id, deletedAt: new Date() },
      ])
      .returning({ id: contacts.id });
    await db.insert(objectGrants).values({
      entityType: "contact",
      entityId: shared!.id,
      principalType: "user",
      principalId: kim.id,
      level: "read",
    });
    const [pipeline] = await db.insert(pipelines).values({ name: "P" }).returning();
    const [stage] = await db
      .insert(pipelineStages)
      .values({ name: "S", pipelineId: pipeline!.id })
      .returning();
    await db.insert(deals).values({
      title: "Brook",
      currency: "EUR",
      ownerId: alex.id,
      pipelineId: pipeline!.id,
      stageId: stage!.id,
    });
    expect((await lookup(a.access_token)).body).toEqual({
      contacts: [
        { id: mine!.id, name: "André Brook" },
        { id: shared!.id, name: "Robin Brook" },
        { id: group!.id, name: "Team Brook" },
      ],
    });
    expect((await lookup(k.access_token)).body).toEqual({
      contacts: [
        { id: theirs!.id, name: "Kim Brook" },
        { id: shared!.id, name: "Robin Brook" },
      ],
    });
    expect((await lookup(a.access_token, "brook andre")).body.contacts).toEqual([
      { id: mine!.id, name: "André Brook" },
    ]);
    expect((await lookup(a.access_token, "contact@example.org")).body.contacts).toEqual([]);
    // Check the same contacts against CRM's ordinary single-record access.
    for (const [cookie, expected] of [
      [alexCookie, [200, 200, 404, 200]],
      [kimCookie, [200, 404, 200, 404]],
    ] as const) {
      const actual = [];
      for (const row of [shared, mine, theirs, group]) {
        actual.push((await request("GET", "/api/v1/contacts/" + row!.id, { cookie })).status);
      }
      expect(actual).toEqual(expected);
    }
    await db.delete(objectGrants).where(eq(objectGrants.entityId, shared!.id));
    await db.delete(teamMembers).where(eq(teamMembers.teamId, team.id));
    expect((await lookup(k.access_token)).body.contacts).toHaveLength(1);
    expect((await lookup(a.access_token)).body.contacts).toHaveLength(2);
  });

  it("only starts for the registered installation, callback and exact permission", async () => {
    const invalid: Record<string, string>[] = [
      { redirect_uri: origin + ".invalid/api/v1/connections/crm/callback" },
      { redirect_uri: redirect_uri + "?next=test" },
      { client_id: "other" },
      { scope: "contacts:lookup contacts:read" },
      { code_challenge_method: "plain" },
      { code_challenge: "" },
      { state: "" },
    ];
    for (const override of invalid) {
      const bad = await authorize(override);
      expect(bad.status).toBe(400);
      expect(bad.headers.has("location")).toBe(false);
    }
    const duplicate = "/oauth/hub/authorize?" + new URLSearchParams(params) + "&state=" + params.state;
    expect((await request("GET", duplicate)).status).toBe(400);
    vi.stubEnv("HUB_ORIGIN", "");
    resetConfigForTests();
    expect((await authorize()).status).toBe(404);
    expect(await getDb().select().from(hubRequests)).toEqual([]);
  });

  it("requires a live approving session and consumes a declined request without granting access", async () => {
    const cookie = await signInUser();
    const proof = await consent(cookie);
    const token = (await createApiKey({ role: "manager" })).token;
    const body = { proof, approve: true };
    const path = "/api/v1/me/hub/consent";
    expect((await request("POST", path, { body })).status).toBe(401);
    expect((await request("POST", path, { body, token })).status).toBe(403);
    expect(
      (await request("POST", path, { body, cookie, headers: { origin: "https://other.example.org" } }))
        .status,
    ).toBe(403);
    expect((await decide(await signInUser(), proof)).status).toBe(403);
    const result = await decide(cookie, proof, false);
    expect(result.status).toBe(200);
    const url = new URL(result.body.redirect);
    expect(url.origin + url.pathname).toBe(redirect_uri);
    expect(Object.fromEntries(url.searchParams)).toEqual({ state: params.state, error: "access_denied" });
    expect((await decide(cookie, proof)).status).toBe(404);
    expect(await getDb().select().from(hubGrants)).toEqual([]);
  });

  it("binds codes to PKCE and the callback, enforces one use and rejects ambiguous requests", async () => {
    const cookie = await signInUser();
    const code = await codeFor(cookie);
    const invalid: Record<string, string>[] = [{ code_verifier: "B".repeat(43) }, { redirect_uri: origin }];
    for (const extra of invalid) {
      expect(await (await exchange(code, extra)).json()).toEqual({ error: "invalid_grant" });
    }
    const form = new URLSearchParams({
      client_id,
      grant_type: "authorization_code",
      code,
      redirect_uri,
      code_verifier: verifier,
    });
    form.append("code", code);
    const duplicate = await createApp().request("/oauth/hub/token", { method: "POST", body: form });
    expect(await duplicate.json()).toEqual({ error: "invalid_request" });
    const tokens = (await (await exchange(code)).json()) as { access_token: string };
    expect((await lookup(tokens.access_token)).status).toBe(200);
    expect(await (await exchange(code)).json()).toEqual({ error: "invalid_grant" });
    expect((await lookup(tokens.access_token)).status).toBe(403);
    const expired = await codeFor(cookie);
    await getDb()
      .update(hubGrants)
      .set({ expiresAt: new Date(0) });
    expect((await exchange(expired)).status).toBe(400);
  });

  it("rotates both tokens, detects reuse even after another rotation and isolates separate approvals", async () => {
    const cookie = await signInUser();
    const first = await connect(cookie);
    const other = await connect(cookie);
    const second = (await (await refresh(first.refresh_token)).json()) as typeof first;
    expect(second.access_token).not.toBe(first.access_token);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await lookup(first.access_token)).status).toBe(401);
    const third = (await (await refresh(second.refresh_token)).json()) as typeof first;
    expect((await lookup(third.access_token)).status).toBe(200);
    expect(await (await refresh(first.refresh_token)).json()).toEqual({ error: "invalid_grant" });
    expect((await lookup(third.access_token)).status).toBe(403);
    expect((await refresh(third.refresh_token)).status).toBe(400);
    expect((await lookup(other.access_token)).status).toBe(200);
    for (let i = 0; i < 2; i++) {
      expect((await postForm("revoke", { token: other.refresh_token })).status).toBe(200);
    }
    expect((await lookup(other.access_token)).status).toBe(403);
  });

  it("serializes concurrent refreshes and revokes the grant on the second attempt", async () => {
    const tokens = await connect(await signInUser());
    const responses = await Promise.all([refresh(tokens.refresh_token), refresh(tokens.refresh_token)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
    const issued = (await responses.find((r) => r.ok)!.json()) as typeof tokens;
    expect((await lookup(issued.access_token)).status).toBe(403);
  });

  it("expires access and the entire grant separately, then purges the token history", async () => {
    const db = getDb();
    const cookie = await signInUser();
    const tokens = await connect(cookie);
    await db.update(hubGrants).set({ accessExpiresAt: new Date(0) });
    expect((await lookup(tokens.access_token)).status).toBe(401);
    const next = (await (await refresh(tokens.refresh_token)).json()) as typeof tokens;
    expect((await lookup(next.access_token)).status).toBe(200);
    await db.update(hubGrants).set({ expiresAt: new Date(0) });
    expect((await lookup(next.access_token)).status).toBe(401);
    expect((await refresh(next.refresh_token)).status).toBe(400);
    const proof = await consent(cookie);
    await db.update(hubRequests).set({ expiresAt: new Date(0) });
    expect((await decide(cookie, proof)).status).toBe(404);
    await runTask("maintenance.cleanup", {});
    expect(await db.select().from(hubRequests)).toEqual([]);
    expect(await db.select().from(hubGrants)).toEqual([]);
    expect(await db.select().from(hubRefreshTokens)).toEqual([]);
  });

  it("restricts the grant to the two delegated operations, even alongside a valid cookie", async () => {
    const cookie = await signInUser();
    const { access_token: token, refresh_token } = await connect(cookie);
    const body = { query: "Brook" };
    const key = await createApiKey({ role: "manager" });
    for (const credentials of [
      {},
      { cookie },
      { token, cookie },
      { token: refresh_token },
      { token: key.token },
      { token: "invalid" },
      { token: token + ", Bearer " + token },
    ]) {
      const denied = await request("POST", search, { body, ...credentials });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("www-authenticate")).toMatch(/^Bearer/);
    }
    for (const path of ["/me", "/contacts", "/users", "/me/hub"]) {
      expect((await request("GET", "/api/v1" + path, { token, cookie })).status, path).toBe(401);
    }
    expect(
      (await request("GET", "/api/v1/me", { cookie, headers: { authorization: "Bearer" } })).status,
    ).toBe(401);
    expect((await request("POST", "/api/v1/exports/full", { token, cookie })).status).toBe(401);
    expect(
      (await request("POST", "/api/v1/contacts", { token, cookie, body: { firstName: "Hidden" } })).status,
    ).toBe(401);
    expect((await request("POST", "/mcp", { token, cookie, body: {} })).status).toBe(401);
    expect((await request("GET", "/api/v1/contacts", { token: key.token })).status).toBe(200);
  });

  it("allows only the approving person to see and revoke a connection", async () => {
    const cookie = await signInUser();
    const other = await signInUser();
    const { access_token: token, refresh_token } = await connect(cookie);
    const path = "/api/v1/me/hub";
    const list = await request("GET", path, { cookie });
    expect(list.body).toEqual({
      items: [
        {
          followUps: false,
          id: expect.any(String),
          createdAt: expect.any(String),
          expiresAt: expect.any(String),
          hubOrigin: origin,
        },
      ],
    });
    const revoke = path + "/" + list.body.items[0].id;
    expect((await request("GET", path, { cookie: other })).body.items).toEqual([]);
    expect((await request("DELETE", revoke, { cookie: other })).status).toBe(404);
    expect((await request("GET", access, { token })).status).toBe(204);
    expect((await request("DELETE", revoke, { cookie })).status).toBe(200);
    expect((await request("GET", access, { token })).status).toBe(403);
    expect((await lookup(token)).status).toBe(403);
    expect((await refresh(refresh_token)).status).toBe(400);
    expect((await request("GET", path, { cookie })).body.items).toEqual([]);
  });

  it("honours current roles and permanently revokes access and pending codes on deactivation", async () => {
    const admin = await createUser({ role: "admin", password });
    const cookie = await signIn(admin.email, password);
    const person = await signInUser();
    const { account, access_token, refresh_token } = await connect(person);
    const patch = async (body: object) =>
      expect((await request("PATCH", "/api/v1/users/" + account.id, { cookie, body })).status).toBe(200);
    await getDb().insert(contacts).values({ lastName: "Brook", ownerId: admin.id });
    await patch({ role: "admin" });
    expect((await lookup(access_token)).body.contacts).toHaveLength(1);
    await patch({ role: "viewer" });
    expect((await lookup(access_token)).body.contacts).toHaveLength(0);
    const code = await codeFor(person);
    await patch({ isActive: false });
    expect((await lookup(access_token)).status).toBe(403);
    await patch({ isActive: true });
    expect((await lookup(access_token)).status).toBe(403);
    expect((await refresh(refresh_token)).status).toBe(400);
    expect((await exchange(code)).status).toBe(400);
  });

  it("keeps the connection while IAM gives no answer, and revokes it when IAM refuses the person", async () => {
    const user = await createUser({ password });
    const tokens = await connect(await signIn(user.email, password));
    await signInThrough("iam", user);
    const iam = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", iam);
    const refreshWhen = async (answer: Response | Error) => {
      await setLink({ validUntil: new Date(Date.now() - 1000) });
      if (answer instanceof Error) iam.mockRejectedValueOnce(answer);
      else iam.mockResolvedValueOnce(answer);
      return refresh(tokens.refresh_token);
    };

    for (const outage of [new Error("offline"), new Response("{}", { status: 503 })]) {
      const unavailable = await refreshWhen(outage);
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ error: { code: "unavailable" } });
    }
    const renewed = await refreshWhen(iamAnswer());
    expect(renewed.status).toBe(200);
    tokens.refresh_token = ((await renewed.json()) as typeof tokens).refresh_token;

    const refused = await refreshWhen(Response.json({ active: false }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "invalid_grant" });
    expect((await refreshWhen(iamAnswer())).status).toBe(400);
  });

  it("revokes the connection when a spent token is used again, also while IAM gives no answer", async () => {
    const user = await createUser({ password });
    const tokens = await connect(await signIn(user.email, password));
    expect((await refresh(tokens.refresh_token)).status).toBe(200);
    await signInThrough("iam", user);
    await setLink({ validUntil: new Date(Date.now() - 1000) });
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")));
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
    expect(await getDb().select().from(hubGrants)).toMatchObject([{ revokedAt: expect.any(Date) }]);
  });

  it("applies the current two-factor enrollment requirement to new and existing grants", async () => {
    const cookie = await signInUser();
    const tokens = await connect(cookie);
    const proof = await consent(cookie);
    await getDb().insert(settings).values({ key: "requireTwoFactor", value: true });
    expect((await decide(cookie, proof)).status).toBe(403);
    expect((await lookup(tokens.access_token)).status).toBe(403);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
  });

  it("binds approvals, exchanges and lookups to both configured installations", async () => {
    const cookie = await signInUser();
    const tokens = await connect(cookie);
    const proof = await consent(cookie);
    for (const key of ["HUB_ORIGIN", "APP_URL"]) {
      vi.stubEnv(key, "https://other.example.org");
      resetConfigForTests();
      expect((await decide(cookie, proof)).status).toBe(key === "APP_URL" ? 403 : 404);
      expect((await lookup(tokens.access_token)).status).toBe(403);
      expect((await refresh(tokens.refresh_token)).status).toBe(400);
      vi.unstubAllEnvs();
      vi.stubEnv("HUB_ORIGIN", origin);
      resetConfigForTests();
    }
  });

  it("bounds and validates literal search and shares a per-person limit with the access check", async () => {
    const { account, access_token: token } = await connect(await signInUser());
    const db = getDb();
    await db
      .insert(contacts)
      .values(Array.from({ length: 11 }, (_, n) => ({ firstName: "Brook " + n, ownerId: account.id })));
    const found = await lookup(token, " Brook ");
    expect(found.body.contacts).toHaveLength(10);
    expect(found.headers.get("cache-control")).toBe("no-store");
    expect((await lookup(token, "%")).body.contacts).toEqual([]);
    for (const body of [{ query: " " }, { query: "x".repeat(101) }, { query: "Brook", includeEmail: true }]) {
      expect((await request("POST", search, { token, body })).status).toBe(422);
    }
    expect((await request("POST", search + "?q=test", { token, body: { query: "Brook" } })).status).toBe(400);
    await db
      .update(rateLimitBuckets)
      .set({ count: 60 })
      .where(eq(rateLimitBuckets.key, "hub-person:" + account.id));
    const limited = await request("GET", access, { token });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await lookup(token)).status).toBe(429);
  });

  it("publishes the delegated permission and both endpoints in OpenAPI", async () => {
    const spec = (await request("GET", "/api/v1/openapi.json")).body;
    expect(spec.components.securitySchemes.hubGrant.flows.authorizationCode).toMatchObject({
      authorizationUrl: "http://localhost:3000/oauth/hub/authorize",
      tokenUrl: "http://localhost:3000/oauth/hub/token",
      scopes: { "contacts:lookup": expect.any(String) },
    });
    expect(spec.paths["/hub/contacts/access"].get.security).toEqual([{ hubGrant: ["contacts:lookup"] }]);
    expect(spec.paths["/hub/contacts/search"].post.security).toEqual([{ hubGrant: ["contacts:lookup"] }]);
  });
});
