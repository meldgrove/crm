import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import { decryptSecret } from "../../core/crypto";
import { emitEvent } from "../../core/events";
import { resetConfigForTests } from "../../config";
import { logger } from "../../logger";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const password = "long-enough-password";

async function adminCookie() {
  const admin = await createUser({ role: "superadmin", password });
  return signIn(admin.email, password);
}

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfigForTests();
}

describe("webhooks", () => {
  let cookie: string;
  beforeEach(async () => {
    await resetDatabase();
    cookie = await adminCookie();
  });
  afterEach(() => setEnv({ WEBHOOK_ALLOW_HTTP: undefined, WEBHOOK_ALLOW_PRIVATE_NETWORKS: undefined }));

  const create = (body: Record<string, unknown>) =>
    request("POST", "/api/v1/webhooks", {
      cookie,
      body: { name: "Deal alerts", url: "https://hooks.example.org/crm", topics: ["deal.created"], ...body },
    });

  it("returns the secret only when creating and rotating", async () => {
    const created = await create({ topics: ["deal.created", "deal.stage_changed"] });
    expect(created.status).toBe(200);
    const { webhook, secret } = created.body;
    expect(secret).toMatch(/^whsec_[\w-]{43}$/);
    expect(webhook).toMatchObject({
      name: "Deal alerts",
      urlHint: "https://hooks.example.org",
      topics: ["deal.created", "deal.stage_changed"],
      isActive: true,
      status: "active",
      consecutiveFailures: 0,
      lastDelivery: null,
    });
    expect(webhook).not.toHaveProperty("secret");

    const [row] = await getDb()
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, webhook.id));
    expect(row!.secretEncrypted).not.toContain(secret);
    expect(decryptSecret(row!.secretEncrypted)).toBe(secret);

    const list = await request("GET", "/api/v1/webhooks", { cookie });
    const single = await request("GET", `/api/v1/webhooks/${webhook.id}`, { cookie });
    const patched = await request("PATCH", `/api/v1/webhooks/${webhook.id}`, {
      cookie,
      body: { name: "Deals" },
    });
    for (const response of [list, single, patched]) {
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toContain(secret);
      expect(JSON.stringify(response.body)).not.toContain("secret");
    }

    const rotated = await request("POST", `/api/v1/webhooks/${webhook.id}/rotate-secret`, { cookie });
    expect(rotated.status).toBe(200);
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.secret).not.toBe(secret);
    const [after] = await getDb()
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, webhook.id));
    expect(decryptSecret(after!.secretEncrypted)).toBe(rotated.body.secret);

    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "webhook"), eq(auditLog.entityId, webhook.id)));
    expect(entries.map((entry) => entry.action).sort()).toEqual([
      "webhook.created",
      "webhook.secret_rotated",
      "webhook.updated",
    ]);
    for (const entry of entries) {
      expect(entry.category).toBe("security");
      expect(JSON.stringify(entry.changes)).not.toContain(secret);
      expect(JSON.stringify(entry.changes)).not.toContain(rotated.body.secret);
    }
  });

  it("keeps the URL encrypted and shows only its server", async () => {
    const logged: unknown[] = [];
    for (const level of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const token = "path-token-4c1d";
    const url = `https://hooks.example.org/in/${token}?key=${token}`;
    const { webhook } = (await create({ url })).body;
    const stored = async () => {
      const [row] = await getDb()
        .select()
        .from(webhookSubscriptions)
        .where(eq(webhookSubscriptions.id, webhook.id));
      return row!.url;
    };
    expect(await stored()).not.toContain("example.org");
    expect(decryptSecret(await stored())).toBe(url);

    // Leaving it out keeps it, and so does the same URL again.
    const before = await stored();
    const patch = (body: Record<string, unknown>) =>
      request("PATCH", `/api/v1/webhooks/${webhook.id}`, { cookie, body });
    expect((await patch({ name: "Deals" })).body.urlHint).toBe("https://hooks.example.org");
    expect((await patch({ url })).status).toBe(200);
    expect((await patch({ url: "" })).status).toBe(422);
    expect(await stored()).toBe(before);
    expect((await patch({ url: `${url}2` })).body.urlHint).toBe("https://hooks.example.org");
    expect(decryptSecret(await stored())).toBe(`${url}2`);
    expect((await patch({ url: `https://other.example.org/${token}` })).status).toBe(200);

    // With another key the page asks for it again.
    const key = process.env.ENCRYPTION_KEY;
    setEnv({ ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64") });
    try {
      expect((await request("GET", "/api/v1/webhooks", { cookie })).body.items[0].urlHint).toBeNull();
      expect((await patch({ url: "https://new.example.org/in" })).body.urlHint).toBe(
        "https://new.example.org",
      );
    } finally {
      setEnv({ ENCRYPTION_KEY: key });
    }
    await request("DELETE", `/api/v1/webhooks/${webhook.id}`, { cookie });

    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityType, "webhook"))
      .orderBy(asc(auditLog.createdAt));
    expect(entries.map((entry) => entry.changes.url ?? null)).toEqual([
      "https://hooks.example.org",
      null,
      ["https://hooks.example.org", "https://hooks.example.org"],
      ["https://hooks.example.org", "https://other.example.org"],
      [null, "https://new.example.org"],
      null,
    ]);
    const audited = await request("GET", "/api/v1/audit?entityType=webhook", { cookie });
    for (const text of [entries, logged, audited.body]) {
      expect(JSON.stringify(text)).not.toContain(token);
    }
    vi.restoreAllMocks();
  });

  it("validates topics", async () => {
    expect((await create({ topics: [] })).status).toBe(422);
    expect((await create({ topics: ["contact.exploded"] })).status).toBe(422);
    // The test topic is sent by the test button only.
    expect((await create({ topics: ["webhook.test"] })).status).toBe(422);
    const wildcard = await create({ topics: ["contact.created", "*"] });
    expect(wildcard.status).toBe(200);
    expect(wildcard.body.webhook.topics).toEqual(["*"]);
    const duplicates = await create({ topics: ["contact.created", "contact.created"] });
    expect(duplicates.body.webhook.topics).toEqual(["contact.created"]);
  });

  it("requires https and refuses local targets", async () => {
    for (const url of [
      "http://hooks.example.org/crm",
      "https://localhost/crm",
      "https://127.0.0.1/crm",
      "https://10.0.0.8/crm",
      "https://[::1]/crm",
      "https://169.254.169.254/latest",
      "https://user:pass@hooks.example.org/crm",
      "hooks.example.org",
    ]) {
      const response = await create({ url });
      expect(response.status, url).toBe(422);
      expect(response.body.error.fields.url, url).toBeDefined();
    }
    setEnv({ WEBHOOK_ALLOW_HTTP: "true" });
    expect((await create({ url: "http://hooks.example.org/crm" })).status).toBe(200);
    expect((await create({ url: "http://127.0.0.1:8080/crm" })).status).toBe(422);
    setEnv({ WEBHOOK_ALLOW_PRIVATE_NETWORKS: "true" });
    expect((await create({ url: "http://127.0.0.1:8080/crm" })).status).toBe(200);
  });

  it("updates, pauses, enables and deletes", async () => {
    const { webhook } = (await create({})).body;
    const paused = await request("PATCH", `/api/v1/webhooks/${webhook.id}`, {
      cookie,
      body: { isActive: false, topics: ["*"], url: "https://other.example.org/in" },
    });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({
      status: "paused",
      isActive: false,
      topics: ["*"],
      urlHint: "https://other.example.org",
    });

    await getDb()
      .update(webhookSubscriptions)
      .set({ disabledAt: new Date(), consecutiveFailures: 20 })
      .where(eq(webhookSubscriptions.id, webhook.id));
    expect((await request("GET", `/api/v1/webhooks/${webhook.id}`, { cookie })).body.status).toBe("disabled");
    const enabled = await request("POST", `/api/v1/webhooks/${webhook.id}/enable`, { cookie });
    expect(enabled.status).toBe(200);
    expect(enabled.body).toMatchObject({
      status: "active",
      isActive: true,
      consecutiveFailures: 0,
      disabledAt: null,
    });

    await emitEvent(getDb(), "contact.created", { id: "c1" });
    const deleted = await request("DELETE", `/api/v1/webhooks/${webhook.id}`, { cookie });
    expect(deleted.status).toBe(200);
    expect((await request("GET", `/api/v1/webhooks/${webhook.id}`, { cookie })).status).toBe(404);
    expect(await getDb().select().from(webhookDeliveries)).toHaveLength(0);
    expect((await request("DELETE", `/api/v1/webhooks/${webhook.id}`, { cookie })).status).toBe(404);
  });

  it("emits events only to matching, active subscriptions", async () => {
    const deals = (await create({ topics: ["deal.created"] })).body.webhook;
    const everything = (await create({ name: "All", topics: ["*"] })).body.webhook;
    const paused = (await create({ name: "Paused", topics: ["*"], isActive: false })).body.webhook;
    const disabled = (await create({ name: "Disabled", topics: ["*"] })).body.webhook;
    await getDb()
      .update(webhookSubscriptions)
      .set({ disabledAt: new Date() })
      .where(eq(webhookSubscriptions.id, disabled.id));

    await getDb().transaction(async (tx) => {
      await emitEvent(tx, "deal.created", { id: "deal-1", title: "Grant" });
      await emitEvent(tx, "contact.updated", { id: "contact-1" });
    });
    // A rolled-back transaction sends nothing.
    await getDb()
      .transaction(async (tx) => {
        await emitEvent(tx, "deal.created", { id: "deal-2" });
        throw new Error("rollback");
      })
      .catch(() => undefined);

    const rows = await getDb().select().from(webhookDeliveries);
    const bySubscription = (id: string) =>
      rows.filter((row) => row.subscriptionId === id).map((row) => row.topic);
    expect(bySubscription(deals.id)).toEqual(["deal.created"]);
    expect(bySubscription(everything.id).sort()).toEqual(["contact.updated", "deal.created"]);
    expect(bySubscription(paused.id)).toEqual([]);
    expect(bySubscription(disabled.id)).toEqual([]);
    const dealEvents = rows.filter((row) => row.topic === "deal.created");
    expect(new Set(dealEvents.map((row) => row.eventId)).size).toBe(1);
    expect(dealEvents[0]!.payload).toMatchObject({
      id: dealEvents[0]!.eventId,
      topic: "deal.created",
      data: { id: "deal-1", title: "Grant" },
    });
    const jobs = await getDb().execute<{ count: number }>(
      sql`select count(*) as count from graphile_worker.jobs where task_identifier = 'webhook.deliver'`,
    );
    expect(jobs.rows[0]!.count).toBe(3);
  });

  it("is for superadmins only, never for API keys", async () => {
    const { webhook } = (await create({})).body;
    const member = await createUser({ role: "manager", password });
    const memberCookie = await signIn(member.email, password);
    const { token } = await createApiKey({ role: "manager" });
    for (const auth of [{ cookie: memberCookie }, { token }]) {
      expect((await request("GET", "/api/v1/webhooks", auth)).status).toBe(403);
      expect((await request("GET", `/api/v1/webhooks/${webhook.id}`, auth)).status).toBe(403);
      expect(
        (
          await request("POST", "/api/v1/webhooks", {
            ...auth,
            body: { name: "x", url: "https://hooks.example.org/x", topics: ["*"] },
          })
        ).status,
      ).toBe(403);
      expect((await request("POST", `/api/v1/webhooks/${webhook.id}/rotate-secret`, auth)).status).toBe(403);
    }
  });

  it("answers 404 for unknown webhooks and deliveries", async () => {
    const id = "6a3a4ad8-5b55-4d0a-8f16-1d2b6f9b0c11";
    expect((await request("GET", `/api/v1/webhooks/${id}`, { cookie })).status).toBe(404);
    expect((await request("GET", `/api/v1/webhooks/${id}/deliveries`, { cookie })).status).toBe(404);
    expect((await request("GET", `/api/v1/webhooks/deliveries/${id}`, { cookie })).status).toBe(404);
    expect((await request("POST", `/api/v1/webhooks/deliveries/${id}/redeliver`, { cookie })).status).toBe(
      404,
    );
    expect((await request("GET", "/api/v1/webhooks/not-a-uuid", { cookie })).status).toBe(422);
  });
});
