import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { updatesResponseSchema, type UpdaterStatus } from "@crm/shared/api/updates";
import { resetConfigForTests } from "../../config";
import { getDb } from "../../db/client";
import { auditLog } from "../../db/schema";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "correct-horse-battery";

const STATUS: UpdaterStatus = {
  updater: "0.2.0",
  mode: "host",
  channel: "stable",
  channelLocked: null,
  installed: "0.2.0",
  available: {
    version: "0.2.1",
    preview: false,
    publishedAt: "2026-11-18T08:00:00.000Z",
    url: "https://github.com/meldgrove/crm/releases/tag/v0.2.1",
    notes: ["Show who changed a contact last"],
    changes: 1,
    installsAt: "2026-11-21T08:00:00.000Z",
    failed: null,
  },
  attention: null,
  installing: null,
  last: null,
  checking: false,
  checkedAt: "2026-11-19T08:00:00.000Z",
  error: null,
  automatic: true,
  cooldown: "3d",
  window: "02:00-05:00",
  timezone: "UTC",
};

type Received = { method: string; path: string; body: unknown };
type Reply = { status: number; body: unknown; delayMs?: number };

/** A stand-in for the updater's API: answers from `routes`, records every request. */
let updater: Server;
let updaterUrl: string;
let received: Received[] = [];
let routes: Record<string, Reply> = {};

async function readBody(request: IncomingMessage) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : undefined;
}

beforeAll(async () => {
  updater = createServer(async (req, res) => {
    const key = `${req.method} ${req.url}`;
    received.push({ method: req.method!, path: req.url!, body: await readBody(req) });
    const reply = routes[key] ?? { status: 404, body: { error: "Not found." } };
    if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
    if (res.destroyed) return;
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => updater.listen(0, "127.0.0.1", resolve));
  updaterUrl = `http://127.0.0.1:${(updater.address() as AddressInfo).port}`;
});

afterAll(async () => {
  updater.closeAllConnections();
  await new Promise((resolve) => updater.close(resolve));
});

function useUpdater(url: string) {
  process.env.UPDATER_URL = url;
  resetConfigForTests();
}

async function adminCookie() {
  const admin = await createUser({ role: "admin", password: PASSWORD });
  return signIn(admin.email, PASSWORD);
}

describe("updates", () => {
  beforeEach(async () => {
    await resetDatabase();
    received = [];
    routes = { "GET /v1/status": { status: 200, body: STATUS } };
    useUpdater(updaterUrl);
  });
  afterEach(() => {
    delete process.env.UPDATER_URL;
    delete process.env.APP_VERSION;
    resetConfigForTests();
  });

  it("shows the updater's status and the CRM's version to administrators", async () => {
    process.env.APP_VERSION = "0.2.0";
    resetConfigForTests();
    const cookie = await adminCookie();
    const response = await request("GET", "/api/v1/updates", { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(updatesResponseSchema.parse(response.body)).toEqual({
      app: { version: "0.2.0" },
      reachable: true,
      updater: STATUS,
      error: null,
    });
  });

  it("is for signed-in administrators only, never for API keys", async () => {
    const manager = await createUser({ role: "manager", password: PASSWORD });
    const managerCookie = await signIn(manager.email, PASSWORD);
    const { token } = await createApiKey({ role: "admin" });
    for (const [method, path, body] of [
      ["GET", "/api/v1/updates", undefined],
      ["POST", "/api/v1/updates/check", {}],
      ["POST", "/api/v1/updates/install", { version: "0.2.1" }],
      ["POST", "/api/v1/updates/channel", { channel: "preview" }],
    ] as const) {
      expect((await request(method, path, { body })).status).toBe(401);
      expect((await request(method, path, { cookie: managerCookie, body })).status).toBe(403);
      expect((await request(method, path, { token, body })).status).toBe(403);
    }
    expect(received).toEqual([]);
  });

  it("rejects cross-site requests", async () => {
    const cookie = await adminCookie();
    const response = await request("POST", "/api/v1/updates/install", {
      cookie,
      body: { version: "0.2.1" },
      headers: { origin: "https://evil.example.org" },
    });
    expect(response.status).toBe(403);
    expect(received).toEqual([]);
  });

  it("validates the version and the channel before it calls the updater", async () => {
    const cookie = await adminCookie();
    for (const version of ["latest", "0.2", "0.2.1-rc.1", "0.2.1; rm -rf /", "sha256:ABCDEF012345", ""]) {
      const response = await request("POST", "/api/v1/updates/install", { cookie, body: { version } });
      expect(response.status, version).toBe(422);
    }
    expect(
      (await request("POST", "/api/v1/updates/channel", { cookie, body: { channel: "nightly" } })).status,
    ).toBe(422);
    expect(received).toEqual([]);
  });

  it("installs: passes the version on, answers 202 and records it in the audit log", async () => {
    routes["POST /v1/install"] = {
      status: 202,
      body: {
        ...STATUS,
        installing: {
          version: "0.2.1-preview.3",
          startedAt: STATUS.checkedAt,
          manual: true,
          stage: "requested",
        },
      },
    };
    const cookie = await adminCookie();
    const response = await request("POST", "/api/v1/updates/install", {
      cookie,
      body: { version: "0.2.1-preview.3" },
    });
    expect(response.status).toBe(202);
    expect(response.body.updater.installing.version).toBe("0.2.1-preview.3");
    expect(received).toEqual([{ method: "POST", path: "/v1/install", body: { version: "0.2.1-preview.3" } }]);
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "update.install_requested"));
    expect(entry).toMatchObject({
      category: "security",
      entityType: "updates",
      changes: { version: "0.2.1-preview.3", from: "0.2.0" },
    });

    // An image without a version is named by its digest.
    routes["POST /v1/install"] = { status: 202, body: STATUS };
    const digest = await request("POST", "/api/v1/updates/install", {
      cookie,
      body: { version: "sha256:0123456789ab" },
    });
    expect(digest.status).toBe(202);
  });

  it("answers 409 with the updater's reason and its latest status when it refuses", async () => {
    routes["POST /v1/install"] = { status: 409, body: { error: "0.2.1 is being installed." } };
    routes["POST /v1/channel"] = {
      status: 409,
      body: { error: "The platform's image tag latest decides. Change it there." },
    };
    const cookie = await adminCookie();
    const install = await request("POST", "/api/v1/updates/install", { cookie, body: { version: "0.2.1" } });
    expect(install.status).toBe(409);
    expect(updatesResponseSchema.parse(install.body)).toEqual({
      app: { version: null },
      reachable: true,
      updater: STATUS,
      error: "0.2.1 is being installed.",
    });
    const channel = await request("POST", "/api/v1/updates/channel", {
      cookie,
      body: { channel: "preview" },
    });
    expect(channel.status).toBe(409);
    expect(channel.body.error).toBe("The platform's image tag latest decides. Change it there.");
    expect(await getDb().select().from(auditLog).where(eq(auditLog.entityType, "updates"))).toHaveLength(0);
  });

  it("passes a failure of the updater on as it is, never as a refusal", async () => {
    const busy = { error: "The updater is busy. Try again in a minute." };
    routes["POST /v1/install"] = { status: 503, body: busy };
    routes["POST /v1/check"] = { status: 503, body: busy };
    const cookie = await adminCookie();
    const install = await request("POST", "/api/v1/updates/install", { cookie, body: { version: "0.2.1" } });
    expect(install.status).toBe(503);
    expect(updatesResponseSchema.parse(install.body)).toEqual({
      app: { version: null },
      reachable: true,
      updater: null,
      error: "The updater is busy. Try again in a minute.",
    });
    const check = await request("POST", "/api/v1/updates/check", { cookie, body: {} });
    expect(check.status).toBe(503);
    expect(check.body.error).toBe("The updater is busy. Try again in a minute.");
    // No second call for the latest status, and nothing in the audit log.
    expect(received.map((call) => call.path)).toEqual(["/v1/install", "/v1/check"]);
    expect(await getDb().select().from(auditLog).where(eq(auditLog.entityType, "updates"))).toHaveLength(0);

    // An installation the updater took (202) stays accepted, also when its answer is not a status.
    routes["POST /v1/install"] = { status: 202, body: { unexpected: true } };
    const unreadable = await request("POST", "/api/v1/updates/install", {
      cookie,
      body: { version: "0.2.1" },
    });
    expect(unreadable.status).toBe(202);
    expect(unreadable.body).toMatchObject({ reachable: true, updater: null });
  });

  it("checks and switches the channel", async () => {
    const preview: UpdaterStatus = { ...STATUS, channel: "preview", cooldown: null };
    routes["POST /v1/check"] = { status: 200, body: { ...STATUS, checkedAt: "2026-11-19T09:00:00.000Z" } };
    routes["POST /v1/channel"] = { status: 200, body: preview };
    const cookie = await adminCookie();
    const check = await request("POST", "/api/v1/updates/check", { cookie, body: {} });
    expect(check.status).toBe(200);
    expect(check.body.updater.checkedAt).toBe("2026-11-19T09:00:00.000Z");
    const channel = await request("POST", "/api/v1/updates/channel", {
      cookie,
      body: { channel: "preview" },
    });
    expect(channel.status).toBe(200);
    expect(channel.body.updater).toEqual(preview);
    expect(received.at(-1)).toEqual({ method: "POST", path: "/v1/channel", body: { channel: "preview" } });
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "update.channel_changed"));
    expect(entry?.changes).toEqual({ channel: "preview" });
  });

  it("answers reachable: false when no updater answers, is switched off, or takes too long", async () => {
    const cookie = await adminCookie();

    // Nothing listens on the port.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    useUpdater(`http://127.0.0.1:${port}`);
    for (const [method, path, body] of [
      ["GET", "/api/v1/updates", undefined],
      ["POST", "/api/v1/updates/install", { version: "0.2.1" }],
    ] as const) {
      const response = await request(method, path, { cookie, body });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        app: { version: null },
        reachable: false,
        updater: null,
        error: "The update service is not reachable.",
      });
    }

    // Empty: off, without a call.
    useUpdater("");
    const off = await request("GET", "/api/v1/updates", { cookie });
    expect(off.body).toMatchObject({ reachable: false, updater: null });
    expect(received).toEqual([]);

    // Slower than the 3 seconds of a status request.
    useUpdater(updaterUrl);
    routes["GET /v1/status"] = { status: 200, body: STATUS, delayMs: 3_500 };
    const started = Date.now();
    const slow = await request("GET", "/api/v1/updates", { cookie });
    expect(Date.now() - started).toBeLessThan(3_400);
    expect(slow.body).toMatchObject({
      reachable: false,
      updater: null,
      error: "The update service did not answer in time.",
    });
  });

  it("reports an updater error on GET as reachable, without a status", async () => {
    routes["GET /v1/status"] = { status: 500, body: { error: "state.json is not readable." } };
    const cookie = await adminCookie();
    const response = await request("GET", "/api/v1/updates", { cookie });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      app: { version: null },
      reachable: true,
      updater: null,
      error: "state.json is not readable.",
    });
  });
});
