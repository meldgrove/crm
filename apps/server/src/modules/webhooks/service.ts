import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { WEBHOOK_TEST_TOPIC, WEBHOOK_WILDCARD } from "@crm/shared/webhooks";
import type {
  CreateWebhook,
  UpdateWebhook,
  Webhook,
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryList,
  WebhookDeliveryListQuery,
  WebhookList,
  WebhookStatus,
  WebhookWithSecret,
} from "@crm/shared/api/webhooks";
import { users, webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import {
  requireSuperadmin,
  requireSuperadminOrOperator,
  type AdminContext,
  type ServiceContext,
} from "../../core/context";
import { audit, diff } from "../../core/audit";
import { encryptSecret } from "../../core/crypto";
import { enqueueWebhookDelivery, webhookPayload } from "../../core/events";
import { conflict, fieldError, notFound } from "../../http/errors";
import { config } from "../../config";
import { attemptDelivery, FAILURE_THRESHOLD } from "./delivery";
import { checkWebhookUrl, networkPolicy } from "./network";
import { generateWebhookSecret } from "./signature";
import { readUrl, urlServer } from "./url";

type SubscriptionRow = typeof webhookSubscriptions.$inferSelect;
type DeliveryRow = typeof webhookDeliveries.$inferSelect;

function statusOf(row: Pick<SubscriptionRow, "isActive" | "disabledAt">): WebhookStatus {
  if (row.disabledAt) return "disabled";
  return row.isActive ? "active" : "paused";
}

function toDelivery(row: DeliveryRow): WebhookDelivery {
  return {
    id: row.id,
    webhookId: row.subscriptionId,
    eventId: row.eventId,
    topic: row.topic,
    status: row.status,
    attempts: row.attempts,
    responseStatus: row.responseStatus,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
  };
}

/** Webhooks with their creator and last delivery, newest first. */
async function loadWebhooks(ctx: AdminContext, where?: SQL): Promise<Webhook[]> {
  const rows = await ctx.db
    .select({ subscription: webhookSubscriptions, creator: { id: users.id, name: users.name } })
    .from(webhookSubscriptions)
    .leftJoin(users, eq(users.id, webhookSubscriptions.createdBy))
    .where(where)
    .orderBy(desc(webhookSubscriptions.createdAt));
  if (rows.length === 0) return [];
  const latest = await ctx.db
    .selectDistinctOn([webhookDeliveries.subscriptionId], {
      subscriptionId: webhookDeliveries.subscriptionId,
      status: webhookDeliveries.status,
      responseStatus: webhookDeliveries.responseStatus,
      createdAt: webhookDeliveries.createdAt,
    })
    .from(webhookDeliveries)
    .where(
      inArray(
        webhookDeliveries.subscriptionId,
        rows.map((row) => row.subscription.id),
      ),
    )
    .orderBy(webhookDeliveries.subscriptionId, desc(webhookDeliveries.createdAt));
  const lastBySubscription = new Map(latest.map((row) => [row.subscriptionId, row]));
  return rows.map(({ subscription, creator }) => {
    const last = lastBySubscription.get(subscription.id);
    return {
      id: subscription.id,
      name: subscription.name,
      urlHint: urlServer(readUrl(subscription.url)),
      topics: subscription.topics,
      isActive: subscription.isActive,
      status: statusOf(subscription),
      consecutiveFailures: subscription.consecutiveFailures,
      failureThreshold: FAILURE_THRESHOLD,
      disabledAt: subscription.disabledAt?.toISOString() ?? null,
      lastDelivery: last
        ? {
            status: last.status,
            responseStatus: last.responseStatus,
            createdAt: last.createdAt.toISOString(),
          }
        : null,
      createdBy: creator?.id ? { id: creator.id, name: creator.name } : null,
      createdAt: subscription.createdAt.toISOString(),
      updatedAt: subscription.updatedAt.toISOString(),
    };
  });
}

async function loadWebhook(ctx: AdminContext, id: string): Promise<Webhook> {
  const [webhook] = await loadWebhooks(ctx, eq(webhookSubscriptions.id, id));
  if (!webhook) throw notFound("Webhook not found");
  return webhook;
}

async function subscriptionRow(ctx: AdminContext, id: string): Promise<SubscriptionRow> {
  const [row] = await ctx.db.select().from(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
  if (!row) throw notFound("Webhook not found");
  return row;
}

function validUrl(url: string): string {
  const checked = checkWebhookUrl(url, networkPolicy());
  if ("error" in checked) throw fieldError("url", checked.error);
  return checked.url;
}

/** Unique topics; `*` alone when it is chosen, since it covers everything. */
function normalizeTopics(topics: string[]): string[] {
  if (topics.includes(WEBHOOK_WILDCARD)) return [WEBHOOK_WILDCARD];
  return [...new Set(topics)];
}

export async function listWebhooks(ctx: AdminContext): Promise<WebhookList> {
  requireSuperadminOrOperator(ctx);
  return { items: await loadWebhooks(ctx) };
}

export async function getWebhook(ctx: AdminContext, id: string): Promise<Webhook> {
  requireSuperadminOrOperator(ctx);
  return loadWebhook(ctx, id);
}

export async function createWebhook(ctx: AdminContext, input: CreateWebhook): Promise<WebhookWithSecret> {
  const admin = requireSuperadminOrOperator(ctx);
  const url = validUrl(input.url);
  const topics = normalizeTopics(input.topics);
  const secret = generateWebhookSecret();
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(webhookSubscriptions)
      .values({
        name: input.name,
        url: encryptSecret(url),
        topics,
        isActive: input.isActive ?? true,
        secretEncrypted: encryptSecret(secret),
        createdBy: admin.id,
      })
      .returning({ id: webhookSubscriptions.id });
    await audit(tx, ctx, {
      category: "security",
      action: "webhook.created",
      entityType: "webhook",
      entityId: row!.id,
      changes: { name: input.name, url: urlServer(url), topics, isActive: input.isActive ?? true },
    });
    return row!.id;
  });
  return { webhook: await loadWebhook(ctx, id), secret };
}

export async function updateWebhook(ctx: AdminContext, id: string, input: UpdateWebhook): Promise<Webhook> {
  requireSuperadminOrOperator(ctx);
  const before = await subscriptionRow(ctx, id);
  const next: Partial<Pick<SubscriptionRow, "name" | "topics" | "isActive">> = {};
  if (input.name !== undefined) next.name = input.name;
  if (input.topics !== undefined) next.topics = normalizeTopics(input.topics);
  if (input.isActive !== undefined) next.isActive = input.isActive;
  const changes = diff(before, next);
  const url = input.url === undefined ? undefined : validUrl(input.url);
  const currentUrl = readUrl(before.url);
  const newUrl = url === currentUrl ? undefined : url;
  if (newUrl !== undefined) changes.url = [urlServer(currentUrl), urlServer(newUrl)];
  if (Object.keys(changes).length > 0) {
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(webhookSubscriptions)
        .set({
          ...next,
          // A new receiver starts with a clean failure count.
          ...(newUrl !== undefined ? { url: encryptSecret(newUrl), consecutiveFailures: 0 } : {}),
          updatedAt: new Date(),
        })
        .where(eq(webhookSubscriptions.id, id));
      await audit(tx, ctx, {
        category: "security",
        action: "webhook.updated",
        entityType: "webhook",
        entityId: id,
        changes,
      });
    });
  }
  return loadWebhook(ctx, id);
}

/** Deletes a webhook and its delivery log. Queued deliveries are dropped. */
export async function deleteWebhook(ctx: AdminContext, id: string): Promise<void> {
  requireSuperadminOrOperator(ctx);
  const before = await subscriptionRow(ctx, id);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
    await audit(tx, ctx, {
      category: "security",
      action: "webhook.deleted",
      entityType: "webhook",
      entityId: id,
      changes: { name: before.name, url: urlServer(readUrl(before.url)), topics: before.topics },
    });
  });
}

/** A new signing secret, effective for the next attempt. The old one stops working at once. */
export async function rotateWebhookSecret(ctx: AdminContext, id: string): Promise<WebhookWithSecret> {
  requireSuperadminOrOperator(ctx);
  await subscriptionRow(ctx, id);
  const secret = generateWebhookSecret();
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(webhookSubscriptions)
      .set({ secretEncrypted: encryptSecret(secret), updatedAt: new Date() })
      .where(eq(webhookSubscriptions.id, id));
    await audit(tx, ctx, {
      category: "security",
      action: "webhook.secret_rotated",
      entityType: "webhook",
      entityId: id,
    });
  });
  return { webhook: await loadWebhook(ctx, id), secret };
}

/** Turns a paused or disabled webhook back on and resets its failure count. */
export async function enableWebhook(ctx: AdminContext, id: string): Promise<Webhook> {
  requireSuperadminOrOperator(ctx);
  const before = await subscriptionRow(ctx, id);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(webhookSubscriptions)
      .set({ isActive: true, disabledAt: null, consecutiveFailures: 0, updatedAt: new Date() })
      .where(eq(webhookSubscriptions.id, id));
    await audit(tx, ctx, {
      category: "security",
      action: "webhook.enabled",
      entityType: "webhook",
      entityId: id,
      changes: {
        status: [statusOf(before), "active"],
        consecutiveFailures: [before.consecutiveFailures, 0],
      },
    });
  });
  return loadWebhook(ctx, id);
}

/**
 * Sends a `webhook.test` event now (one attempt, also to a paused or disabled
 * webhook) and returns the recorded delivery. Tests never count as failures.
 */
export async function sendTestEvent(ctx: AdminContext, id: string): Promise<WebhookDelivery> {
  requireSuperadminOrOperator(ctx);
  const subscription = await subscriptionRow(ctx, id);
  const payload = webhookPayload(WEBHOOK_TEST_TOPIC, {
    webhook: { id: subscription.id, name: subscription.name },
    message: `Test event from ${config().APP_NAME}`,
  });
  const [row] = await ctx.db
    .insert(webhookDeliveries)
    .values({ subscriptionId: id, eventId: payload.id, topic: WEBHOOK_TEST_TOPIC, payload })
    .returning({ id: webhookDeliveries.id });
  await attemptDelivery(row!.id, { finalAttempt: true, force: true });
  const [delivery] = await ctx.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, row!.id));
  return toDelivery(delivery!);
}

export async function listDeliveries(
  ctx: ServiceContext,
  webhookId: string,
  query: WebhookDeliveryListQuery,
): Promise<WebhookDeliveryList> {
  requireSuperadmin(ctx);
  await subscriptionRow(ctx, webhookId);
  const where = and(
    eq(webhookDeliveries.subscriptionId, webhookId),
    query.status ? eq(webhookDeliveries.status, query.status) : undefined,
  );
  const [total] = await ctx.db.select({ count: count() }).from(webhookDeliveries).where(where);
  const rows = await ctx.db
    .select()
    .from(webhookDeliveries)
    .where(where)
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: rows.map(toDelivery),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

async function deliveryRow(ctx: AdminContext, deliveryId: string): Promise<DeliveryRow> {
  const [row] = await ctx.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId));
  if (!row) throw notFound("Delivery not found");
  return row;
}

export async function getDelivery(ctx: ServiceContext, deliveryId: string): Promise<WebhookDeliveryDetail> {
  requireSuperadmin(ctx);
  const row = await deliveryRow(ctx, deliveryId);
  let nextAttemptAt: string | null = null;
  if (row.status === "pending") {
    const job = await ctx.db.execute<{ run_at: Date | string }>(
      sql`select run_at from graphile_worker.jobs
          where key = ${`webhook.deliver:${deliveryId}`} and attempts < max_attempts
          limit 1`,
    );
    const runAt = job.rows[0]?.run_at;
    if (runAt) nextAttemptAt = new Date(runAt).toISOString();
  }
  return {
    ...toDelivery(row),
    payload: (row.payload ?? {}) as Record<string, unknown>,
    responseBody: row.responseBody,
    nextAttemptAt,
  };
}

/**
 * Sends a delivery again: same event id and body, a new signature with the
 * current time, and a fresh set of attempts.
 */
export async function redeliver(ctx: ServiceContext, deliveryId: string): Promise<WebhookDelivery> {
  requireSuperadmin(ctx);
  const before = await deliveryRow(ctx, deliveryId);
  const subscription = await subscriptionRow(ctx, before.subscriptionId);
  if (statusOf(subscription) !== "active") {
    throw conflict("Enable the webhook before sending deliveries again");
  }
  const after = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(webhookDeliveries)
      .set({
        status: "pending",
        responseStatus: null,
        responseBody: null,
        lastError: null,
        deliveredAt: null,
        updatedAt: new Date(),
      })
      .where(eq(webhookDeliveries.id, deliveryId))
      .returning();
    await enqueueWebhookDelivery(tx, row!);
    await audit(tx, ctx, {
      category: "security",
      action: "webhook.redelivered",
      entityType: "webhook",
      entityId: subscription.id,
      changes: { deliveryId, eventId: before.eventId, topic: before.topic },
    });
    return row!;
  });
  return toDelivery(after);
}
