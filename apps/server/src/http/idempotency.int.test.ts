import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { apiIdempotency, organizations, outboundMessages } from "../db/schema";
import { insertAccount, mailTo, runJobs, uniqueAddress } from "../email/test-support";
import { clearTransportCache } from "../email/transport";
import { createApiKey, createUser, pendingJobs, request, resetDatabase, signIn } from "../test/helpers";
import { ctx } from "./context";
import { authenticate, requestId } from "./middleware";
import { idempotency } from "./idempotency";
import { AppError, validationError } from "./errors";
import type { AppEnv } from "./env";

/** The API's middleware chain with handlers that count how often they run. */
function testApp() {
  const calls = { create: 0, slow: 0, fail: 0, invalid: 0, remove: 0 };
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const app = new Hono<AppEnv>();
  app.use("*", requestId, authenticate, idempotency);
  app.onError((error, c) =>
    error instanceof AppError
      ? c.json({ error: { code: error.code, message: error.message } }, error.status)
      : c.json({ error: { code: "internal_error", message: "Something went wrong" } }, 500),
  );
  app.post("/things", async (c) => {
    calls.create++;
    const body = await c.req.json();
    return c.json({ run: calls.create, received: body }, 201);
  });
  app.post("/slow", async (c) => {
    calls.slow++;
    await gate;
    return c.json({ run: calls.slow }, 200);
  });
  app.post("/fail", () => {
    calls.fail++;
    throw new Error("boom");
  });
  app.post("/invalid", () => {
    calls.invalid++;
    throw validationError({ name: ["Required"] });
  });
  app.delete("/things/:id", (c) => {
    calls.remove++;
    return c.body(null, 204);
  });
  return { app, calls, release };
}

function send(
  app: Hono<AppEnv>,
  method: string,
  path: string,
  options: { token?: string; cookie?: string; key?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = options.cookie;
  if (options.key !== undefined) headers["idempotency-key"] = options.key;
  return app.request(path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

describe("Idempotency-Key", () => {
  beforeEach(resetDatabase);

  it("replays the stored response for a repeated request", async () => {
    const { app, calls } = testApp();
    const { token } = await createApiKey();
    const first = await send(app, "POST", "/things", { token, key: "job-1", body: { name: "Ada" } });
    expect(first.status).toBe(201);
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    const firstBody = await first.json();

    const repeat = await send(app, "POST", "/things", { token, key: "job-1", body: { name: "Ada" } });
    expect(repeat.status).toBe(201);
    expect(repeat.headers.get("idempotent-replayed")).toBe("true");
    expect(await repeat.json()).toEqual(firstBody);
    expect(calls.create).toBe(1);

    // Another key runs again; so does a request without a key.
    expect((await send(app, "POST", "/things", { token, key: "job-2", body: { name: "Ada" } })).status).toBe(
      201,
    );
    expect((await send(app, "POST", "/things", { token, body: { name: "Ada" } })).status).toBe(201);
    expect(calls.create).toBe(3);
  });

  it("scopes keys to the API key", async () => {
    const { app, calls } = testApp();
    const first = await createApiKey();
    const second = await createApiKey();
    await send(app, "POST", "/things", { token: first.token, key: "shared", body: { n: 1 } });
    const other = await send(app, "POST", "/things", { token: second.token, key: "shared", body: { n: 1 } });
    expect(other.headers.get("idempotent-replayed")).toBeNull();
    expect(calls.create).toBe(2);
  });

  it("answers 409 when the key is reused for a different request", async () => {
    const { app, calls } = testApp();
    const { token } = await createApiKey();
    await send(app, "POST", "/things", { token, key: "job-1", body: { name: "Ada" } });
    const otherBody = await send(app, "POST", "/things", { token, key: "job-1", body: { name: "Grace" } });
    expect(otherBody.status).toBe(409);
    expect(((await otherBody.json()) as { error: { message: string } }).error.message).toMatch(
      /different request/,
    );
    const otherPath = await send(app, "POST", "/things?draft=1", {
      token,
      key: "job-1",
      body: { name: "Ada" },
    });
    expect(otherPath.status).toBe(409);
    const otherMethod = await send(app, "DELETE", "/things", { token, key: "job-1" });
    expect(otherMethod.status).toBe(409);
    expect(calls.create).toBe(1);
  });

  it("answers 409 to a duplicate while the first request is in flight", async () => {
    const { app, calls, release } = testApp();
    const { token } = await createApiKey();
    const first = send(app, "POST", "/slow", { token, key: "slow-1", body: {} });
    // Wait until the first request holds the key.
    for (let i = 0; i < 100 && calls.slow === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.slow).toBe(1);
    const duplicate = await send(app, "POST", "/slow", { token, key: "slow-1", body: {} });
    expect(duplicate.status).toBe(409);
    expect(duplicate.headers.get("retry-after")).toBe("1");
    release();
    expect((await first).status).toBe(200);
    const replay = await send(app, "POST", "/slow", { token, key: "slow-1", body: {} });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(calls.slow).toBe(1);
  });

  it("releases the key after server errors and invalid input", async () => {
    const { app, calls } = testApp();
    const { token } = await createApiKey();
    expect((await send(app, "POST", "/fail", { token, key: "k1", body: {} })).status).toBe(500);
    expect((await send(app, "POST", "/fail", { token, key: "k1", body: {} })).status).toBe(500);
    expect(calls.fail).toBe(2);
    expect((await send(app, "POST", "/invalid", { token, key: "k2", body: {} })).status).toBe(422);
    expect((await send(app, "POST", "/invalid", { token, key: "k2", body: {} })).status).toBe(422);
    expect(calls.invalid).toBe(2);
    // A corrected request may use the released key.
    expect((await send(app, "POST", "/things", { token, key: "k2", body: { ok: true } })).status).toBe(201);
    const rows = await getDb().select().from(apiIdempotency);
    expect(rows.map((row) => row.key)).toEqual(["k2"]);
  });

  it("replays empty responses", async () => {
    const { app, calls } = testApp();
    const { token } = await createApiKey();
    const path = "/things/7c9d0a54-5d0e-4a4b-9d3c-0f8f2a6c1b11";
    expect((await send(app, "DELETE", path, { token, key: "del-1" })).status).toBe(204);
    const replay = await send(app, "DELETE", path, { token, key: "del-1" });
    expect(replay.status).toBe(204);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.text()).toBe("");
    expect(calls.remove).toBe(1);
  });

  it("replays an exported file with its original download headers and a new request ID", async () => {
    const { token } = await createApiKey();
    const download = () =>
      request("POST", "/api/v1/contacts/export", {
        token,
        headers: { "idempotency-key": "export" },
        body: {},
      });
    const first = await download();
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/csv");
    const replay = await download();
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    for (const header of ["content-type", "content-disposition", "cache-control"]) {
      expect(replay.headers.get(header)).toBe(first.headers.get(header));
    }
    expect(replay.headers.get("x-request-id")).not.toBe(first.headers.get("x-request-id"));
    expect(replay.body).toEqual(first.body);
  });

  it("rolls back changes when a route fails after its service returns", async () => {
    const { app } = testApp();
    const { token } = await createApiKey();
    app.post("/partial", async (c) => {
      await ctx(c).db.transaction(async (tx) => {
        await tx.insert(organizations).values({ name: "Example" });
      });
      throw new Error("Response failed");
    });
    const response = await send(app, "POST", "/partial", { token, key: "partial" });
    expect(response.status).toBe(500);
    expect(await getDb().select().from(organizations)).toHaveLength(0);
    expect(await getDb().select().from(apiIdempotency)).toHaveLength(0);
  });

  it("retries a failed replay write without duplicating a record or sending two emails", async () => {
    const db = getDb();
    const { token } = await createApiKey({ role: "admin" });
    const { account } = await insertAccount();
    const address = uniqueAddress("retry");
    const create = () =>
      request("POST", "/api/v1/organizations", {
        token,
        headers: { "idempotency-key": "create" },
        body: { name: "Example" },
      });
    const sendMail = () =>
      request("POST", "/api/v1/emails/send", {
        token,
        headers: { "idempotency-key": "email" },
        body: { accountId: account.id, to: [{ email: address }], subject: "Hello", bodyHtml: "<p>Hello</p>" },
      });
    // Fail only the write that saves the response, after the handler has run.
    await db.execute(sql`
      create function fail_replay() returns trigger language plpgsql as $$
        begin raise exception 'test replay write failure'; end; $$;
      create trigger fail_replay before update of response_status on api_idempotency
        for each row execute function fail_replay()`);
    try {
      expect((await create()).status).toBe(500);
      expect((await sendMail()).status).toBe(500);
      expect(await db.select().from(organizations)).toHaveLength(0);
      expect(await db.select().from(outboundMessages)).toHaveLength(0);
      expect(await pendingJobs("email.send-outbound")).toHaveLength(0);
    } finally {
      await db.execute(sql`drop trigger fail_replay on api_idempotency; drop function fail_replay()`);
    }

    for (const retry of [create, sendMail]) {
      const first = await retry();
      expect(first.status).toBe(200);
      const replay = await retry();
      expect(replay.headers.get("idempotent-replayed")).toBe("true");
      expect(replay.body).toEqual(first.body);
    }
    expect(await db.select().from(organizations)).toHaveLength(1);
    expect(await pendingJobs("email.send-outbound")).toHaveLength(1);
    try {
      await runJobs(["email.send-outbound"]);
      expect(await mailTo(address)).toHaveLength(1);
    } finally {
      clearTransportCache();
    }
  });

  it("forgets keys after 24 hours and takes over abandoned requests", async () => {
    const { app, calls } = testApp();
    const { token, principal } = await createApiKey();
    await send(app, "POST", "/things", { token, key: "old", body: { n: 1 } });
    await getDb()
      .update(apiIdempotency)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(apiIdempotency.key, "old"));
    const fresh = await send(app, "POST", "/things", { token, key: "old", body: { n: 2 } });
    expect(fresh.status).toBe(201);
    expect(fresh.headers.get("idempotent-replayed")).toBeNull();

    // A first request that never finished (crashed process) blocks only for a few minutes.
    await getDb()
      .insert(apiIdempotency)
      .values({
        apiKeyId: principal.id,
        key: "stuck",
        method: "POST",
        path: "/things",
        requestHash: "x",
        createdAt: new Date(Date.now() - 10 * 60_000),
      });
    expect((await send(app, "POST", "/things", { token, key: "stuck", body: {} })).status).toBe(201);
    expect(calls.create).toBe(3);
  });

  it("validates the header and ignores it for sessions and reads", async () => {
    const { app, calls } = testApp();
    const { token } = await createApiKey();
    expect((await send(app, "POST", "/things", { token, key: "x".repeat(201), body: {} })).status).toBe(400);
    expect((await send(app, "POST", "/things", { token, key: "   ", body: {} })).status).toBe(400);
    expect((await send(app, "POST", "/things", { token, key: "käse", body: {} })).status).toBe(400);
    expect((await send(app, "POST", "/things", { token, key: "y".repeat(200), body: {} })).status).toBe(201);

    const user = await createUser({ password: "long-enough-password" });
    const cookie = await signIn(user.email, "long-enough-password");
    await send(app, "POST", "/things", { cookie, key: "session-key", body: {} });
    const again = await send(app, "POST", "/things", { cookie, key: "session-key", body: {} });
    expect(again.headers.get("idempotent-replayed")).toBeNull();
    expect(calls.create).toBe(3);
  });

  it("is mounted on /api/v1 for API keys", async () => {
    const { token } = await createApiKey();
    const first = await request("POST", "/api/v1/api-keys", {
      token,
      headers: { "idempotency-key": "mounted" },
      body: { name: "x", role: "member", scopes: ["contacts:read"] },
    });
    expect(first.status).toBe(403);
    const replay = await request("POST", "/api/v1/api-keys", {
      token,
      headers: { "idempotency-key": "mounted" },
      body: { name: "x", role: "member", scopes: ["contacts:read"] },
    });
    expect(replay.status).toBe(403);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.body).toEqual(first.body);
  });
});
