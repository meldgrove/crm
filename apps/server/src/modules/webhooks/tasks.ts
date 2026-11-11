import { z } from "zod";
import { and, inArray, lt } from "drizzle-orm";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { getDb } from "../../db/client";
import { webhookDeliveries } from "../../db/schema";
import { attemptDelivery } from "./delivery";

/** Days a finished delivery stays in the log. */
export const DELIVERY_RETENTION_DAYS = 30;

/**
 * Delivers one webhook event (see delivery.ts). A failed attempt throws so
 * Graphile Worker retries it with exponential backoff; the last attempt, a
 * refused target or a paused webhook ends the job without throwing.
 */
const deliver = defineTask(
  "webhook.deliver",
  z.object({ deliveryId: z.uuid() }),
  async ({ deliveryId }, helpers) => {
    const result = await attemptDelivery(deliveryId, {
      finalAttempt: helpers.job.attempts >= helpers.job.max_attempts,
    });
    if (result.outcome === "retry") throw new Error(`Webhook delivery failed: ${result.error}`);
  },
);

/** Removes finished deliveries older than the retention period. */
const cleanup = defineTask("webhook.cleanup", z.object({}).passthrough(), async () => {
  const cutoff = new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86_400_000);
  await getDb()
    .delete(webhookDeliveries)
    .where(
      and(
        inArray(webhookDeliveries.status, ["succeeded", "failed"]),
        lt(webhookDeliveries.updatedAt, cutoff),
      ),
    );
});

export const webhookTasks = [deliver, cleanup] as const;
export const webhookCron: CronDefinition[] = [{ task: "webhook.cleanup", match: "41 3 * * *" }];
