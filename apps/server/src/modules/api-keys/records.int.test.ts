import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Logger, runOnce, type TaskList } from "graphile-worker";
import { isNull } from "drizzle-orm";
import { getDb, getPool } from "../../db/client";
import { contacts, webhookDeliveries } from "../../db/schema";
import { resetConfigForTests } from "../../config";
import { TASKS } from "../../jobs/tasks";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";
import { startReceiver } from "../webhooks/test-receiver";
import { verifyWebhookSignature } from "../webhooks/signature";

/** API keys against a real records endpoint (contacts). */
describe("API keys on record endpoints", () => {
  beforeEach(resetDatabase);

  it("enforces scopes and roles", async () => {
    const reader = await createApiKey({ role: "member", scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/contacts", { token: reader.token })).status).toBe(200);
    const denied = await request("POST", "/api/v1/contacts", {
      token: reader.token,
      body: { firstName: "Ada", lastName: "Example" },
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toContain("contacts:write");

    const unrelated = await createApiKey({ role: "member", scopes: ["deals:read"] });
    expect((await request("GET", "/api/v1/contacts", { token: unrelated.token })).status).toBe(403);

    // A viewer key holding a write scope (only possible directly in the database) still cannot write.
    const viewer = await createApiKey({ role: "viewer", scopes: ["contacts:read", "contacts:write"] });
    expect((await request("GET", "/api/v1/contacts", { token: viewer.token })).status).toBe(200);
    const viewerWrite = await request("POST", "/api/v1/contacts", {
      token: viewer.token,
      body: { firstName: "Ada", lastName: "Example" },
    });
    expect(viewerWrite.status).toBe(403);
    expect(await getDb().select().from(contacts)).toHaveLength(0);
  });

  it("creates a contact once per Idempotency-Key", async () => {
    const writer = await createApiKey({ role: "member", scopes: ["contacts:read", "contacts:write"] });
    const send = (body: Record<string, unknown>) =>
      request("POST", "/api/v1/contacts", {
        token: writer.token,
        headers: { "idempotency-key": "import-row-17" },
        body,
      });
    const body = { firstName: "Grace", lastName: "Example", email: "grace@example.org" };
    const first = await send(body);
    expect(first.status).toBeLessThan(300);
    const replay = await send(body);
    expect(replay.status).toBe(first.status);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(await getDb().select().from(contacts).where(isNull(contacts.deletedAt))).toHaveLength(1);

    const changed = await send({ ...body, firstName: "Grazia" });
    expect(changed.status).toBe(409);
    expect(await getDb().select().from(contacts)).toHaveLength(1);
  });
});

describe("webhooks for API writes", () => {
  let receiver: Awaited<ReturnType<typeof startReceiver>>;
  beforeAll(async () => {
    receiver = await startReceiver();
  });
  afterAll(async () => {
    await receiver.close();
  });
  beforeEach(async () => {
    process.env.WEBHOOK_ALLOW_HTTP = "true";
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = "true";
    resetConfigForTests();
    await resetDatabase();
    receiver.requests.length = 0;
  });
  afterEach(() => {
    delete process.env.WEBHOOK_ALLOW_HTTP;
    delete process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;
    resetConfigForTests();
  });

  it("delivers contact.created for a contact created with an API key", async () => {
    const admin = await createUser({ role: "superadmin", password: "long-enough-password" });
    const cookie = await signIn(admin.email, "long-enough-password");
    const created = await request("POST", "/api/v1/webhooks", {
      cookie,
      body: { name: "Contacts", url: receiver.url, topics: ["contact.created"] },
    });
    const { secret } = created.body;
    const writer = await createApiKey({ role: "member", scopes: ["contacts:write", "contacts:read"] });
    const contact = await request("POST", "/api/v1/contacts", {
      token: writer.token,
      body: { firstName: "Ada", lastName: "Example", email: "ada@example.org" },
    });
    expect(contact.status).toBeLessThan(300);
    expect(await getDb().select().from(webhookDeliveries)).toHaveLength(1);

    const task = TASKS.find((candidate) => candidate.name === "webhook.deliver")!;
    const taskList: TaskList = {
      "webhook.deliver": (payload, helpers) =>
        (task.handler as (payload: unknown, h: typeof helpers) => Promise<void>)(
          task.schema.parse(payload),
          helpers,
        ),
    };
    await runOnce({ pgPool: getPool(), taskList, logger: new Logger(() => () => undefined) });

    expect(receiver.requests).toHaveLength(1);
    const [received] = receiver.requests;
    expect(
      verifyWebhookSignature({
        secret,
        body: received!.body,
        timestamp: received!.headers["x-webhook-timestamp"] as string,
        signature: received!.headers["x-webhook-signature"] as string,
      }),
    ).toBe(true);
    const event = JSON.parse(received!.body);
    expect(event.topic).toBe("contact.created");
    expect(event.data.id).toBe(contact.body.id);
  });
});
