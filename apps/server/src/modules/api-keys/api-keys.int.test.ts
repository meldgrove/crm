import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { roleAtLeast } from "@crm/shared/roles";
import { getDb } from "../../db/client";
import { apiKeys, auditLog, users } from "../../db/schema";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";
import { resetConfigForTests } from "../../config";
import { authenticate, requestId } from "../../http/middleware";
import { ctx } from "../../http/context";
import { requireScope } from "../../core/context";
import { AppError, forbidden } from "../../http/errors";
import type { AppEnv } from "../../http/env";

const password = "long-enough-password";

async function signedInAdmin() {
  const admin = await createUser({ role: "superadmin", password, name: "Ada Admin" });
  return { admin, cookie: await signIn(admin.email, password) };
}

/**
 * The authentication chain of the API with one scoped endpoint, the way
 * record modules check API keys: the scope first, then the role.
 */
function probeApp() {
  const app = new Hono<AppEnv>();
  app.use("*", requestId, authenticate);
  app.onError((error, c) =>
    error instanceof AppError
      ? c.json({ error: { code: error.code, message: error.message } }, error.status)
      : c.json({ error: { code: "internal_error", message: error.message } }, 500),
  );
  app.get("/contacts", (c) => {
    requireScope(ctx(c), "contacts:read");
    return c.json({ items: [] });
  });
  app.post("/contacts", (c) => {
    const context = ctx(c);
    requireScope(context, "contacts:write");
    if (!roleAtLeast(context.principal.role, "member")) throw forbidden("Viewers cannot change data");
    return c.json({ ok: true });
  });
  return app;
}

describe("API keys", () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    delete process.env.API_RATE_LIMIT_PER_MINUTE;
    resetConfigForTests();
  });

  it("creates a key once, lists it, renames it and revokes it", async () => {
    const { admin, cookie } = await signedInAdmin();
    const created = await request("POST", "/api/v1/api-keys", {
      cookie,
      body: {
        name: "Newsletter sync",
        description: "Reads contacts",
        role: "member",
        scopes: ["contacts:write", "contacts:read", "contacts:read"],
      },
    });
    expect(created.status).toBe(200);
    const { apiKey, token } = created.body;
    expect(token).toMatch(/^crm_[\w-]{43}$/);
    expect(apiKey).toMatchObject({
      name: "Newsletter sync",
      description: "Reads contacts",
      role: "member",
      scopes: ["contacts:read", "contacts:write"],
      status: "active",
      lastUsedAt: null,
      revokedAt: null,
      prefix: token.slice(0, 10),
      createdBy: { id: admin.id, name: "Ada Admin", isActive: true },
    });
    // Default expiry: one year.
    const days = (new Date(apiKey.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(364);
    expect(days).toBeLessThan(366);

    // The token authenticates (403 from an account endpoint, not 401) and records its use.
    expect((await request("GET", "/api/v1/me", { token })).status).toBe(403);
    // The token is never returned again.
    const list = await request("GET", "/api/v1/api-keys", { cookie });
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(list.body.items[0].lastUsedAt).not.toBeNull();

    const renamed = await request("PATCH", `/api/v1/api-keys/${apiKey.id}`, {
      cookie,
      body: { name: "Mailing sync", description: "" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: "Mailing sync", description: null });

    const revoked = await request("POST", `/api/v1/api-keys/${apiKey.id}/revoke`, { cookie });
    expect(revoked.status).toBe(200);
    expect(revoked.body.status).toBe("revoked");
    expect((await request("GET", "/api/v1/me", { token })).status).toBe(401);
    // Revoking again changes nothing.
    const again = await request("POST", `/api/v1/api-keys/${apiKey.id}/revoke`, { cookie });
    expect(again.body.revokedAt).toBe(revoked.body.revokedAt);

    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "api_key"), eq(auditLog.entityId, apiKey.id)));
    expect(entries.map((entry) => entry.action).sort()).toEqual([
      "api_key.created",
      "api_key.revoked",
      "api_key.updated",
    ]);
    expect(entries.every((entry) => entry.category === "security")).toBe(true);
    const [stored] = await getDb().select().from(apiKeys).where(eq(apiKeys.id, apiKey.id));
    for (const entry of entries) {
      expect(JSON.stringify(entry.changes)).not.toContain(token);
      expect(JSON.stringify(entry.changes)).not.toContain(stored!.keyHash);
    }
  });

  it("validates role, scopes and expiry", async () => {
    const { cookie } = await signedInAdmin();
    const create = (body: Record<string, unknown>) =>
      request("POST", "/api/v1/api-keys", {
        cookie,
        body: { name: "Key", role: "member", scopes: ["contacts:read"], ...body },
      });
    expect((await create({ role: "admin" })).status).toBe(422);
    expect((await create({ scopes: [] })).status).toBe(422);
    expect((await create({ scopes: ["users:write"] })).status).toBe(422);
    const viewerWrite = await create({ role: "viewer", scopes: ["contacts:read", "contacts:write"] });
    expect(viewerWrite.status).toBe(422);
    expect(viewerWrite.body.error.fields.scopes).toBeDefined();
    const past = await create({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
    expect(past.status).toBe(422);
    expect(past.body.error.fields.expiresAt).toBeDefined();

    const never = await create({ expiresAt: null });
    expect(never.status).toBe(200);
    expect(never.body.apiKey.expiresAt).toBeNull();
    const chosen = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const dated = await create({ expiresAt: chosen });
    expect(dated.body.apiKey.expiresAt).toBe(chosen);
  });

  it("is for superadmins only, never for API keys", async () => {
    const member = await createUser({ role: "member", password });
    const memberCookie = await signIn(member.email, password);
    expect((await request("GET", "/api/v1/api-keys", { cookie: memberCookie })).status).toBe(403);
    const { token } = await createApiKey({ role: "manager" });
    expect((await request("GET", "/api/v1/api-keys", { token })).status).toBe(403);
    const created = await request("POST", "/api/v1/api-keys", {
      token,
      body: { name: "Escalation", role: "manager", scopes: ["contacts:read"] },
    });
    expect(created.status).toBe(403);
    expect((await request("GET", "/api/v1/api-keys")).status).toBe(401);
  });

  it("rejects expired keys", async () => {
    const { principal, token } = await createApiKey();
    expect((await request("GET", "/api/v1/me", { token })).status).toBe(403);
    await getDb()
      .update(apiKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiKeys.id, principal.id));
    expect((await request("GET", "/api/v1/me", { token })).status).toBe(401);
    expect((await request("GET", "/api/v1/me", { token: `${token}x` })).status).toBe(401);
  });

  it("keeps keys working when their creator is deactivated, and flags them", async () => {
    const { cookie } = await signedInAdmin();
    const creator = await createUser({ role: "superadmin", password });
    const creatorCookie = await signIn(creator.email, password);
    const created = await request("POST", "/api/v1/api-keys", {
      cookie: creatorCookie,
      body: { name: "Report export", role: "viewer", scopes: ["contacts:read"] },
    });
    const { token, apiKey } = created.body;
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, creator.id));

    const app = probeApp();
    const read = await app.request("/contacts", { headers: { authorization: `Bearer ${token}` } });
    expect(read.status).toBe(200);
    const list = await request("GET", "/api/v1/api-keys", { cookie });
    const listed = list.body.items.find((item: { id: string }) => item.id === apiKey.id);
    expect(listed.createdBy).toEqual({ id: creator.id, name: creator.name, isActive: false });
    expect(listed.status).toBe("active");
  });

  it("enforces scopes and keeps viewer keys read-only", async () => {
    const app = probeApp();
    const call = (method: string, token: string) =>
      app.request("/contacts", { method, headers: { authorization: `Bearer ${token}` } });

    const reader = await createApiKey({ role: "member", scopes: ["contacts:read"] });
    expect((await call("GET", reader.token)).status).toBe(200);
    const denied = await call("POST", reader.token);
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { message: string } }).error.message).toContain(
      "contacts:write",
    );

    const other = await createApiKey({ role: "member", scopes: ["deals:read"] });
    expect((await call("GET", other.token)).status).toBe(403);

    const writer = await createApiKey({ role: "member", scopes: ["contacts:read", "contacts:write"] });
    expect((await call("POST", writer.token)).status).toBe(200);

    // A viewer key holding a write scope (created directly) still cannot write.
    const viewer = await createApiKey({ role: "viewer", scopes: ["contacts:read", "contacts:write"] });
    expect((await call("GET", viewer.token)).status).toBe(200);
    expect((await call("POST", viewer.token)).status).toBe(403);
  });

  it("documents API key and webhook endpoints in the OpenAPI document", async () => {
    const response = await request("GET", "/api/v1/openapi.json");
    expect(response.status).toBe(200);
    const paths = Object.keys(response.body.paths);
    for (const path of [
      "/api-keys",
      "/api-keys/{id}",
      "/api-keys/{id}/revoke",
      "/webhooks",
      "/webhooks/{id}",
      "/webhooks/{id}/rotate-secret",
      "/webhooks/{id}/test",
      "/webhooks/{id}/enable",
      "/webhooks/{id}/deliveries",
      "/webhooks/deliveries/{deliveryId}",
      "/webhooks/deliveries/{deliveryId}/redeliver",
    ]) {
      expect(paths, path).toContain(path);
    }
    const schemas = Object.keys(response.body.components.schemas);
    expect(schemas).toEqual(
      expect.arrayContaining(["ApiKey", "CreatedApiKey", "Webhook", "WebhookDeliveryDetail"]),
    );
  });

  it("limits requests per key and minute", async () => {
    process.env.API_RATE_LIMIT_PER_MINUTE = "2";
    resetConfigForTests();
    const { token } = await createApiKey();
    const { token: otherToken } = await createApiKey();
    expect((await request("GET", "/api/v1/me", { token })).status).toBe(403);
    expect((await request("GET", "/api/v1/me", { token })).status).toBe(403);
    const limited = await request("GET", "/api/v1/me", { token });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Other keys have their own budget.
    expect((await request("GET", "/api/v1/me", { token: otherToken })).status).toBe(403);
  });
});
