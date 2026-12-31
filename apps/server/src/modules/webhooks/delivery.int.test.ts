import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Logger, runOnce, type TaskList } from "graphile-worker";
import { getDb, getPool } from "../../db/client";
import { webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import { emitEvent, WEBHOOK_MAX_ATTEMPTS } from "../../core/events";
import { encryptSecret } from "../../core/crypto";
import { resetConfigForTests } from "../../config";
import { createUser, request, resetDatabase, runTask, signIn } from "../../test/helpers";
import { TASKS } from "../../jobs/tasks";
import { logger } from "../../logger";
import { FAILURE_THRESHOLD, RESPONSE_BODY_LIMIT } from "./delivery";
import { RefusedTargetError, resolveTarget } from "./network";
import { verifyWebhookSignature } from "./signature";
import { startReceiver } from "./test-receiver";
import { sealWebhookUrls } from "./url";

const password = "long-enough-password";
const silent = new Logger(() => () => undefined);

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfigForTests();
}

/** Runs due webhook jobs once through Graphile Worker itself (real retries and backoff). */
async function runWorkerOnce() {
  const task = TASKS.find((candidate) => candidate.name === "webhook.deliver")!;
  const taskList: TaskList = {
    "webhook.deliver": async (payload, helpers) => {
      await (task.handler as (payload: unknown, h: typeof helpers) => Promise<void>)(
        task.schema.parse(payload),
        helpers,
      );
    },
  };
  await runOnce({ pgPool: getPool(), taskList, logger: silent });
  // runOnce can return before a failed job's error and next run time are
  // written (the worker doesn't wait for that write): wait until no job is
  // still locked.
  for (let attempt = 0; attempt < 100; attempt++) {
    const locked = await getDb().execute<{ count: number }>(
      sql`select count(*)::int as count from graphile_worker._private_jobs where locked_at is not null`,
    );
    if (locked.rows[0]!.count === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("A job stayed locked after the worker ran");
}

async function jobRows() {
  const result = await getDb().execute<{
    attempts: number;
    max_attempts: number;
    run_at: Date;
    last_error: string | null;
    queue_name: string | null;
    key: string | null;
  }>(
    sql`select attempts, max_attempts, run_at, last_error, queue_name, key from graphile_worker.jobs where task_identifier = 'webhook.deliver'`,
  );
  return result.rows;
}

describe("webhook delivery", () => {
  let receiver: Awaited<ReturnType<typeof startReceiver>>;
  let cookie: string;

  beforeAll(async () => {
    receiver = await startReceiver();
  });
  afterAll(async () => {
    await receiver.close();
  });
  beforeEach(async () => {
    setEnv({ WEBHOOK_ALLOW_HTTP: "true", WEBHOOK_ALLOW_PRIVATE_NETWORKS: "true" });
    await resetDatabase();
    receiver.requests.length = 0;
    receiver.respond = () => ({ status: 200, body: "thanks" });
    const admin = await createUser({ role: "superadmin", password });
    cookie = await signIn(admin.email, password);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setEnv({ WEBHOOK_ALLOW_HTTP: undefined, WEBHOOK_ALLOW_PRIVATE_NETWORKS: undefined });
  });

  async function createWebhook(topics: string[] = ["contact.created"]) {
    const response = await request("POST", "/api/v1/webhooks", {
      cookie,
      body: { name: "Receiver", url: receiver.url, topics },
    });
    expect(response.status).toBe(200);
    return response.body as { webhook: { id: string }; secret: string };
  }

  async function onlyDelivery() {
    const rows = await getDb().select().from(webhookDeliveries);
    expect(rows).toHaveLength(1);
    return rows[0]!;
  }

  it("signs deliveries so a receiver can verify them", async () => {
    const { webhook, secret } = await createWebhook();
    await getDb().transaction((tx) => emitEvent(tx, "contact.created", { id: "c-1", name: "Ada Example" }));
    await runWorkerOnce();

    expect(receiver.requests).toHaveLength(1);
    const [received] = receiver.requests;
    const { headers, body } = received!;
    expect(received!.method).toBe("POST");
    expect(received!.path).toBe("/hooks/crm");
    expect(headers["content-type"]).toBe("application/json");
    const timestamp = headers["x-webhook-timestamp"] as string;
    expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(10);
    // What a receiver computes, independently of our code.
    const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    expect(headers["x-webhook-signature"]).toBe(`sha256=${expected}`);
    expect(
      verifyWebhookSignature({
        secret,
        body,
        timestamp,
        signature: headers["x-webhook-signature"] as string,
      }),
    ).toBe(true);

    const event = JSON.parse(body);
    expect(Object.keys(event)).toEqual(["id", "topic", "createdAt", "data"]);
    expect(event).toMatchObject({ topic: "contact.created", data: { id: "c-1", name: "Ada Example" } });
    expect(headers["x-webhook-id"]).toBe(event.id);
    expect(headers["x-webhook-topic"]).toBe("contact.created");

    const delivery = await onlyDelivery();
    expect(delivery).toMatchObject({
      status: "succeeded",
      attempts: 1,
      responseStatus: 200,
      responseBody: "thanks",
      lastError: null,
    });
    expect(delivery.deliveredAt).not.toBeNull();

    const list = await request("GET", `/api/v1/webhooks/${webhook.id}/deliveries`, { cookie });
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ total: 1, page: 1, pageSize: 25 });
    expect(list.body.items[0]).toMatchObject({ id: delivery.id, eventId: event.id, status: "succeeded" });
    expect(list.body.items[0]).not.toHaveProperty("payload");
    const detail = await request("GET", `/api/v1/webhooks/deliveries/${delivery.id}`, { cookie });
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ payload: event, responseBody: "thanks", nextAttemptAt: null });
    const succeeded = await request("GET", `/api/v1/webhooks/${webhook.id}/deliveries?status=failed`, {
      cookie,
    });
    expect(succeeded.body.total).toBe(0);
    const listed = await request("GET", `/api/v1/webhooks/${webhook.id}`, { cookie });
    expect(listed.body.lastDelivery).toMatchObject({ status: "succeeded", responseStatus: 200 });
  });

  it("stores only the start of the response body and does not follow redirects", async () => {
    await createWebhook();
    receiver.respond = () => ({ status: 200, body: "x".repeat(20_000) });
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    await runWorkerOnce();
    const delivery = await onlyDelivery();
    expect(delivery.status).toBe("succeeded");
    expect(delivery.responseBody!.length).toBe(RESPONSE_BODY_LIMIT);

    await resetDatabase();
    const admin = await createUser({ role: "superadmin", password });
    cookie = await signIn(admin.email, password);
    await createWebhook();
    receiver.respond = () => ({ status: 302, body: "" });
    await emitEvent(getDb(), "contact.created", { id: "c-2" });
    await runWorkerOnce();
    const redirected = await onlyDelivery();
    expect(redirected).toMatchObject({ status: "pending", responseStatus: 302 });
    expect(redirected.lastError).toMatch(/redirects are not followed/);
    expect(receiver.requests.filter((item) => item.method === "GET")).toHaveLength(0);
  });

  it("stores a response body that contains NUL characters", async () => {
    await createWebhook();
    receiver.respond = () => ({ status: 200, body: "ok\u0000done" });
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    await runWorkerOnce();
    expect(await onlyDelivery()).toMatchObject({ status: "succeeded", responseBody: "okdone" });
  });

  it("keeps a receiver's answer without the path it quotes", async () => {
    const { webhook } = await createWebhook();
    await request("PATCH", `/api/v1/webhooks/${webhook.id}`, {
      cookie,
      body: { url: `${receiver.url}/t%C3%B6ken?key=s%20ecret` },
    });
    receiver.respond = ({ method, path }) => ({
      status: 404,
      body: `Cannot ${method} ${path} (${decodeURIComponent(path)}) ${"x".repeat(RESPONSE_BODY_LIMIT - 30)}${path}`,
    });
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    await runWorkerOnce();
    const { responseBody, responseStatus } = await onlyDelivery();
    expect(responseStatus).toBe(404);
    expect(responseBody).toMatch(/^Cannot POST \*\*\* \(\*\*\*\) x+\*\*\*$/);
  });

  it("tries again when the URL can't be read with this ENCRYPTION_KEY", async () => {
    const { webhook } = await createWebhook();
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    const key = process.env.ENCRYPTION_KEY;
    setEnv({ ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64") });
    await runWorkerOnce();
    setEnv({ ENCRYPTION_KEY: key });
    expect(await onlyDelivery()).toMatchObject({
      status: "pending",
      lastError: "The webhook's URL can't be read with this ENCRYPTION_KEY: enter it again",
    });
    const test = await request("POST", `/api/v1/webhooks/${webhook.id}/test`, { cookie });
    expect(test.body.status).toBe("succeeded");
  });

  it("delivers to a URL of 0.2.3, and encrypts it once when the worker starts", async () => {
    const [{ id }] = (await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "Old",
        url: receiver.url,
        topics: ["contact.created"],
        secretEncrypted: encryptSecret("whsec_x"),
      })
      .returning({ id: webhookSubscriptions.id })) as [{ id: string }];
    const stored = async () => {
      const [row] = await getDb().select().from(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
      return row!.url;
    };
    const infos: unknown[] = [];
    vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => void infos.push(args));
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    await runWorkerOnce();
    expect(receiver.requests).toHaveLength(1);
    // What 0.2.3 stored of an answer that quotes the path.
    await getDb().update(webhookDeliveries).set({ responseBody: "Cannot POST /hooks/crm" });

    await Promise.all([1, 2, 3].map(() => sealWebhookUrls(getDb())));
    expect(infos).toEqual([[{ count: 1 }, "webhook URLs encrypted"]]);
    const sealed = await stored();
    expect(sealed).not.toContain("127.0.0.1");
    expect((await onlyDelivery()).responseBody).toBe("Cannot POST ***");
    await sealWebhookUrls(getDb());
    expect(await stored()).toBe(sealed);
    // Any other format is encrypted too, also one of a later release.
    for (const format of ["v2:0123abcd:AAAA", "v9:later"]) {
      await getDb().update(webhookSubscriptions).set({ url: format });
      await sealWebhookUrls(getDb());
      expect(await stored()).toBe(format);
    }
    await getDb().update(webhookSubscriptions).set({ url: sealed });

    await emitEvent(getDb(), "contact.created", { id: "c-2" });
    await runWorkerOnce();
    expect(receiver.requests.map((item) => item.path)).toEqual(["/hooks/crm", "/hooks/crm"]);
    expect((await request("GET", `/api/v1/webhooks/${id}`, { cookie })).body.urlHint).toBe(
      new URL(receiver.url).origin,
    );
    // After a rollback: 0.2.3 hands the stored text to the same resolveTarget, which refuses it for good.
    await expect(
      resolveTarget(sealed, { allowHttp: true, allowPrivateNetworks: true }),
    ).rejects.toBeInstanceOf(RefusedTargetError);
  });

  it("retries failed attempts with exponential backoff", async () => {
    const { webhook } = await createWebhook();
    receiver.respond = () => ({ status: 503, body: "busy" });
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    const before = Date.now();
    await runWorkerOnce();

    const [job] = await jobRows();
    expect(job).toMatchObject({
      attempts: 1,
      max_attempts: WEBHOOK_MAX_ATTEMPTS,
      queue_name: `webhook:${webhook.id}`,
    });
    expect(job!.last_error).toMatch(/HTTP 503/);
    // Graphile Worker waits exp(attempts) seconds: about 2.7 s after the first failure.
    const delay = new Date(job!.run_at).getTime() - before;
    expect(delay).toBeGreaterThan(2000);
    expect(delay).toBeLessThan(10_000);
    let delivery = await onlyDelivery();
    expect(delivery).toMatchObject({
      status: "pending",
      attempts: 1,
      responseStatus: 503,
      responseBody: "busy",
    });
    const detail = await request("GET", `/api/v1/webhooks/deliveries/${delivery.id}`, { cookie });
    expect(new Date(detail.body.nextAttemptAt).getTime()).toBe(new Date(job!.run_at).getTime());

    // Not due yet: nothing happens.
    await runWorkerOnce();
    expect(receiver.requests).toHaveLength(1);

    // The second attempt succeeds and keeps the event id and body.
    receiver.respond = () => ({ status: 204 });
    await getDb().execute(sql`update graphile_worker._private_jobs set run_at = now()`);
    await runWorkerOnce();
    expect(receiver.requests).toHaveLength(2);
    expect(receiver.requests[1]!.body).toBe(receiver.requests[0]!.body);
    expect(receiver.requests[1]!.headers["x-webhook-id"]).toBe(receiver.requests[0]!.headers["x-webhook-id"]);
    delivery = await onlyDelivery();
    expect(delivery).toMatchObject({
      status: "succeeded",
      attempts: 2,
      responseStatus: 204,
      lastError: null,
    });
    expect(await jobRows()).toHaveLength(0);
  });

  it("fails a delivery after its last attempt and disables the webhook at the threshold", async () => {
    const { webhook } = await createWebhook(["*"]);
    receiver.respond = () => ({ status: 500 });
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    const delivery = await onlyDelivery();

    // Earlier attempts throw so the worker retries; the last one records the failure.
    await expect(runTask("webhook.deliver", { deliveryId: delivery.id }, 1)).rejects.toThrow(/HTTP 500/);
    let subscription = await getDb()
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, webhook.id));
    expect(subscription[0]!.consecutiveFailures).toBe(0);
    await runTask("webhook.deliver", { deliveryId: delivery.id }, 10);
    expect(await onlyDelivery()).toMatchObject({ status: "failed", attempts: 2 });
    subscription = await getDb()
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, webhook.id));
    expect(subscription[0]).toMatchObject({ consecutiveFailures: 1, disabledAt: null });

    // A success resets the count.
    receiver.respond = () => ({ status: 200 });
    await getDb().update(webhookDeliveries).set({ status: "pending" });
    await runTask("webhook.deliver", { deliveryId: delivery.id }, 1);
    subscription = await getDb()
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, webhook.id));
    expect(subscription[0]!.consecutiveFailures).toBe(0);

    // The failure that reaches the threshold disables the webhook.
    receiver.respond = () => ({ status: 500 });
    await getDb()
      .update(webhookSubscriptions)
      .set({ consecutiveFailures: FAILURE_THRESHOLD - 1 })
      .where(eq(webhookSubscriptions.id, webhook.id));
    await getDb().delete(webhookDeliveries);
    await emitEvent(getDb(), "deal.created", { id: "d-1" });
    await emitEvent(getDb(), "deal.updated", { id: "d-1" });
    const [first, second] = await getDb()
      .select()
      .from(webhookDeliveries)
      .orderBy(webhookDeliveries.createdAt);
    await runTask("webhook.deliver", { deliveryId: first!.id }, 10);
    const shown = await request("GET", `/api/v1/webhooks/${webhook.id}`, { cookie });
    expect(shown.body).toMatchObject({ status: "disabled", consecutiveFailures: FAILURE_THRESHOLD });

    // Queued deliveries of a disabled webhook are not sent; new events are not recorded.
    const sent = receiver.requests.length;
    await runTask("webhook.deliver", { deliveryId: second!.id }, 1);
    expect(receiver.requests).toHaveLength(sent);
    const [skipped] = await getDb()
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, second!.id));
    expect(skipped).toMatchObject({ status: "failed", lastError: expect.stringMatching(/disabled/) });
    await emitEvent(getDb(), "deal.deleted", { id: "d-1" });
    expect(await getDb().select().from(webhookDeliveries)).toHaveLength(2);

    // Redelivering needs the webhook enabled again.
    const refused = await request("POST", `/api/v1/webhooks/deliveries/${first!.id}/redeliver`, { cookie });
    expect(refused.status).toBe(409);
    expect((await request("POST", `/api/v1/webhooks/${webhook.id}/enable`, { cookie })).body.status).toBe(
      "active",
    );
    await emitEvent(getDb(), "deal.deleted", { id: "d-1" });
    expect(await getDb().select().from(webhookDeliveries)).toHaveLength(3);
  });

  it("refuses private and loopback targets unless allowed", async () => {
    setEnv({ WEBHOOK_ALLOW_PRIVATE_NETWORKS: undefined });
    // Saved while allowed, or a public name that now resolves to the local machine.
    const targets = [`http://localhost:${receiver.port}/hooks`, `http://127.0.0.1:${receiver.port}/hooks`];
    for (const url of targets) {
      await getDb()
        .insert(webhookSubscriptions)
        .values({ name: url, url, topics: ["*"], secretEncrypted: encryptSecret("whsec_x") });
    }
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    const rows = await getDb().select().from(webhookDeliveries);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      // A refused target fails at once, without retries.
      await runTask("webhook.deliver", { deliveryId: row.id }, 1);
    }
    expect(receiver.requests).toHaveLength(0);
    for (const row of await getDb().select().from(webhookDeliveries)) {
      expect(row.status).toBe("failed");
      expect(row.lastError).toMatch(/private or local network/);
    }
    const subscriptions = await getDb().select().from(webhookSubscriptions);
    expect(subscriptions.map((row) => row.consecutiveFailures)).toEqual([1, 1]);

    // The test button reports the refusal too.
    const [subscription] = subscriptions;
    const test = await request("POST", `/api/v1/webhooks/${subscription!.id}/test`, { cookie });
    expect(test.body).toMatchObject({ status: "failed", topic: "webhook.test" });
    expect(test.body.lastError).toMatch(/private or local network/);
    expect(receiver.requests).toHaveLength(0);
  });

  it("redelivers with the same event id and body and a fresh signature", async () => {
    const { webhook, secret } = await createWebhook();
    await emitEvent(getDb(), "contact.created", { id: "c-1" });
    await runWorkerOnce();
    const delivery = await onlyDelivery();

    // Two minutes later (a moving clock, so timers keep working).
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + 120_000);
    const later = Date.now();
    const redelivered = await request("POST", `/api/v1/webhooks/deliveries/${delivery.id}/redeliver`, {
      cookie,
    });
    expect(redelivered.status).toBe(200);
    expect(redelivered.body).toMatchObject({ id: delivery.id, status: "pending", eventId: delivery.eventId });
    await runWorkerOnce();

    expect(receiver.requests).toHaveLength(2);
    const [first, second] = receiver.requests;
    expect(second!.body).toBe(first!.body);
    expect(second!.headers["x-webhook-id"]).toBe(first!.headers["x-webhook-id"]);
    const firstTimestamp = Number(first!.headers["x-webhook-timestamp"]);
    const secondTimestamp = Number(second!.headers["x-webhook-timestamp"]);
    expect(secondTimestamp - firstTimestamp).toBeGreaterThanOrEqual(119);
    expect(second!.headers["x-webhook-signature"]).not.toBe(first!.headers["x-webhook-signature"]);
    expect(
      verifyWebhookSignature({
        secret,
        body: second!.body,
        timestamp: String(secondTimestamp),
        signature: second!.headers["x-webhook-signature"] as string,
        nowSeconds: Math.floor(later / 1000),
      }),
    ).toBe(true);
    expect(await onlyDelivery()).toMatchObject({ status: "succeeded", attempts: 2 });

    // A rotated secret signs the next attempt.
    const rotated = await request("POST", `/api/v1/webhooks/${webhook.id}/rotate-secret`, { cookie });
    await request("POST", `/api/v1/webhooks/deliveries/${delivery.id}/redeliver`, { cookie });
    await runWorkerOnce();
    const third = receiver.requests[2]!;
    const check = (key: string) =>
      verifyWebhookSignature({
        secret: key,
        body: third.body,
        timestamp: third.headers["x-webhook-timestamp"] as string,
        signature: third.headers["x-webhook-signature"] as string,
        nowSeconds: Math.floor(later / 1000),
      });
    expect(check(rotated.body.secret)).toBe(true);
    expect(check(secret)).toBe(false);
  });

  it("sends test events at once without counting failures", async () => {
    const { webhook } = await createWebhook();
    const sent = await request("POST", `/api/v1/webhooks/${webhook.id}/test`, { cookie });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({
      topic: "webhook.test",
      status: "succeeded",
      attempts: 1,
      responseStatus: 200,
    });
    const event = JSON.parse(receiver.requests[0]!.body);
    expect(event).toMatchObject({
      topic: "webhook.test",
      data: { webhook: { id: webhook.id, name: "Receiver" } },
    });
    expect(receiver.requests[0]!.headers["x-webhook-topic"]).toBe("webhook.test");

    receiver.respond = () => ({ status: 401, body: "bad signature" });
    await request("PATCH", `/api/v1/webhooks/${webhook.id}`, { cookie, body: { isActive: false } });
    const failed = await request("POST", `/api/v1/webhooks/${webhook.id}/test`, { cookie });
    expect(failed.body).toMatchObject({ status: "failed", responseStatus: 401 });
    expect(failed.body.lastError).toMatch(/HTTP 401/);
    const shown = await request("GET", `/api/v1/webhooks/${webhook.id}`, { cookie });
    expect(shown.body).toMatchObject({ status: "paused", consecutiveFailures: 0 });
    expect(await getDb().select().from(webhookDeliveries)).toHaveLength(2);
  });
});
