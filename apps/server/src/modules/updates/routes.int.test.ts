import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { startFakeUpdater, updaterStatus, type FakeUpdater } from "@meldgrove/ui/updates/testing";
import { resetConfigForTests } from "../../config";
import { getDb } from "../../db/client";
import { auditLog } from "../../db/schema";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

/**
 * The CRM's part of the update routes: who may use them, the token, the body
 * checks and the audit log. How they answer the update service's refusals,
 * failures and silence is @meldgrove/ui's, and tested there.
 */
const PASSWORD = "correct-horse-battery";
const TOKEN = "test-updater-token";

let updater: FakeUpdater;

beforeAll(async () => {
  updater = await startFakeUpdater({ token: TOKEN });
});

afterAll(() => updater.close());

async function adminCookie() {
  const admin = await createUser({ role: "superadmin", password: PASSWORD });
  return signIn(admin.email, PASSWORD);
}

function updateAudit() {
  return getDb().select().from(auditLog).where(eq(auditLog.entityType, "updates"));
}

describe("updates", () => {
  beforeEach(async () => {
    await resetDatabase();
    updater.calls.length = 0;
    updater.respond(() => ({ body: updaterStatus() }));
    process.env.UPDATER_URL = updater.url;
    process.env.UPDATER_TOKEN = TOKEN;
    resetConfigForTests();
  });
  afterEach(() => {
    delete process.env.UPDATER_URL;
    delete process.env.UPDATER_TOKEN;
    delete process.env.APP_VERSION;
    resetConfigForTests();
  });

  it("shows superadmins the update service's status and the CRM's version, asking with the token", async () => {
    process.env.APP_VERSION = "0.2.0";
    resetConfigForTests();
    const cookie = await adminCookie();
    const response = await request("GET", "/api/v1/updates", {
      cookie,
      headers: { "x-request-id": "updates-request-1" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // The answer goes out through the CRM's middleware, not past it.
    expect(response.headers.get("x-request-id")).toBe("updates-request-1");
    expect(response.body).toEqual({
      app: { version: "0.2.0" },
      reachable: true,
      updater: updaterStatus(),
      error: null,
    });
    expect(updater.calls).toEqual([
      { method: "GET", path: "/v1/status", body: null, authorization: `Bearer ${TOKEN}` },
    ]);
  });

  it("is for signed-in superadmins only, never for API keys", async () => {
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const cookie = await signIn(admin.email, PASSWORD);
    const manager = await createUser({ role: "manager", password: PASSWORD });
    const managerCookie = await signIn(manager.email, PASSWORD);
    const { token } = await createApiKey({ role: "admin" });
    for (const [method, path, body] of [
      ["GET", "/api/v1/updates", undefined],
      ["POST", "/api/v1/updates/check", {}],
      ["POST", "/api/v1/updates/install", { version: "0.2.1" }],
      ["POST", "/api/v1/updates/channel", { channel: "stable" }],
    ] as const) {
      expect((await request(method, path, { body })).status).toBe(401);
      expect((await request(method, path, { cookie: managerCookie, body })).status).toBe(403);
      expect((await request(method, path, { cookie, body })).status).toBe(403);
      expect((await request(method, path, { token, body })).status).toBe(403);
    }
    expect(updater.calls).toEqual([]);
  });

  it("rejects cross-site requests", async () => {
    const cookie = await adminCookie();
    const response = await request("POST", "/api/v1/updates/install", {
      cookie,
      body: { version: "0.2.1" },
      headers: { origin: "https://evil.example.org" },
    });
    expect(response.status).toBe(403);
    expect(updater.calls).toEqual([]);
  });

  it("validates the version and the channel before it calls the update service", async () => {
    const cookie = await adminCookie();
    for (const body of [{ channel: "preview" }, { channel: "main", version: "0.2.1" }])
      expect((await request("POST", "/api/v1/updates/channel", { cookie, body })).status).toBe(422);
    for (const body of [
      { version: "0.2.1-main.3", source: "unstable", digest: "sha256:" + "a".repeat(64) },
      { version: "0.2.1", source: "main" },
      { version: "0.2.1-rc.3", source: "unstable", digest: "sha256:123" },
    ])
      expect((await request("POST", "/api/v1/updates/install", { cookie, body })).status).toBe(422);
    for (const version of [
      "0.2.1-preview.3",
      "0.2.1-main.3",
      "latest",
      "0.2",
      "0.2.1-rc.1",
      "0.2.1; rm -rf /",
      "sha256:ABCDEF012345",
      "",
    ]) {
      const response = await request("POST", "/api/v1/updates/install", { cookie, body: { version } });
      expect(response.status, version).toBe(422);
    }
    expect(
      (await request("POST", "/api/v1/updates/channel", { cookie, body: { channel: "nightly" } })).status,
    ).toBe(422);
    expect(updater.calls).toEqual([]);
  });

  it("installs: passes the version on, answers 202 and records it in the audit log", async () => {
    updater.respond(() => ({
      status: 202,
      body: updaterStatus({
        installing: {
          version: "0.2.1-main.3",
          startedAt: "2026-11-19T08:00:00.000Z",
          manual: true,
          stage: "requested",
        },
      }),
    }));
    const cookie = await adminCookie();
    const response = await request("POST", "/api/v1/updates/install", {
      cookie,
      body: { version: "0.2.1-main.3", source: "main", digest: "sha256:" + "a".repeat(64) },
    });
    expect(response.status).toBe(202);
    expect(response.body.updater.installing.version).toBe("0.2.1-main.3");
    expect(updater.calls).toEqual([
      {
        method: "POST",
        path: "/v1/install",
        body: { version: "0.2.1-main.3", source: "main", digest: "sha256:" + "a".repeat(64) },
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "update.install_requested"));
    expect(entry).toMatchObject({
      category: "security",
      entityType: "updates",
      changes: { version: "0.2.1-main.3", source: "main", digest: "sha256:" + "a".repeat(64), from: "0.2.0" },
    });
  });

  it("checks for updates", async () => {
    const cookie = await adminCookie();
    expect((await request("POST", "/api/v1/updates/check", { cookie, body: {} })).status).toBe(200);
    expect(updater.calls).toEqual([
      { method: "POST", path: "/v1/check", body: null, authorization: `Bearer ${TOKEN}` },
    ]);
  });

  const channels = ["stable", "unstable", "main", "manual"] as const;
  it.each(channels)("saves and audits the %s update mode", async (channel) => {
    const cookie = await adminCookie();
    const status = updaterStatus({
      channels: [...channels],
      channel,
      automatic: channel !== "manual",
      available: null,
    });
    updater.respond(() => ({ body: status }));
    const response = await request("POST", "/api/v1/updates/channel", { cookie, body: { channel } });
    expect(response.status).toBe(200);
    expect(response.body.updater).toEqual(status);
    expect(updater.calls).toEqual([
      { method: "POST", path: "/v1/channel", body: { channel }, authorization: `Bearer ${TOKEN}` },
    ]);
    expect(await updateAudit()).toMatchObject([{ action: "update.channel_changed", changes: { channel } }]);
  });

  it("records nothing the update service refused", async () => {
    updater.respond((call) =>
      call.path === "/v1/status"
        ? { body: updaterStatus() }
        : { status: 409, body: { error: "0.2.1 is being installed." } },
    );
    const cookie = await adminCookie();
    const install = await request("POST", "/api/v1/updates/install", { cookie, body: { version: "0.2.1" } });
    expect(install.status).toBe(409);
    expect(install.body.error).toBe("0.2.1 is being installed.");
    const channel = await request("POST", "/api/v1/updates/channel", {
      cookie,
      body: { channel: "stable" },
    });
    expect(channel.status).toBe(409);
    expect(await updateAudit()).toHaveLength(0);
  });

  it("sends no token without UPDATER_TOKEN, and names it when the update service needs one", async () => {
    delete process.env.UPDATER_TOKEN;
    resetConfigForTests();
    const cookie = await adminCookie();
    const response = await request("GET", "/api/v1/updates", { cookie });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ reachable: true, updater: null });
    expect(response.body.error).toContain("UPDATER_TOKEN");
    expect(updater.calls).toEqual([{ method: "GET", path: "/v1/status", body: null, authorization: null }]);
  });
});
