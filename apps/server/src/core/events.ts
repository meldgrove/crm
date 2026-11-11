import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { WEBHOOK_WILDCARD, type WebhookDeliveryTopic, type WebhookTopic } from "@crm/shared/webhooks";
import type { DbOrTx } from "../db/client";
import { webhookDeliveries, webhookSubscriptions } from "../db/schema";
import { enqueue } from "../jobs/queue";

/**
 * Attempts per delivery. Graphile Worker waits exp(min(attempt, 10)) seconds
 * between attempts, so twelve attempts span about 16 hours.
 */
export const WEBHOOK_MAX_ATTEMPTS = 12;

/** The JSON body of every delivery. */
export type WebhookPayload = {
  id: string;
  topic: WebhookDeliveryTopic;
  createdAt: string;
  data: Record<string, unknown>;
};

export function webhookPayload(topic: WebhookDeliveryTopic, data: Record<string, unknown>): WebhookPayload {
  return { id: randomUUID(), topic, createdAt: new Date().toISOString(), data };
}

/**
 * Queues one delivery. One queue per subscription sends its deliveries one at
 * a time; the job key makes a redelivery replace a waiting retry instead of
 * adding a second job.
 */
export async function enqueueWebhookDelivery(
  db: DbOrTx,
  delivery: { id: string; subscriptionId: string },
  options: { runAt?: Date } = {},
) {
  await enqueue(
    db,
    "webhook.deliver",
    { deliveryId: delivery.id },
    {
      queueName: `webhook:${delivery.subscriptionId}`,
      maxAttempts: WEBHOOK_MAX_ATTEMPTS,
      jobKey: `webhook.deliver:${delivery.id}`,
      runAt: options.runAt,
    },
  );
}

/**
 * Publishes a domain event to the automation webhooks, in the caller's
 * transaction: one delivery row and one job per matching subscription. If the
 * transaction rolls back, nothing is sent.
 *
 * `data` is the public representation of the record (the same shape the REST
 * API returns), never internal columns.
 */
export async function emitEvent(db: DbOrTx, topic: WebhookTopic, data: Record<string, unknown>) {
  const subscriptions = await db
    .select({ id: webhookSubscriptions.id })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.isActive, true),
        isNull(webhookSubscriptions.disabledAt),
        sql`(${topic} = any(${webhookSubscriptions.topics}) or ${WEBHOOK_WILDCARD} = any(${webhookSubscriptions.topics}))`,
      ),
    );
  if (subscriptions.length === 0) return;
  const payload = webhookPayload(topic, data);
  const rows = await db
    .insert(webhookDeliveries)
    .values(
      subscriptions.map((subscription) => ({
        subscriptionId: subscription.id,
        eventId: payload.id,
        topic,
        payload,
      })),
    )
    .returning({ id: webhookDeliveries.id, subscriptionId: webhookDeliveries.subscriptionId });
  for (const row of rows) await enqueueWebhookDelivery(db, row);
}
