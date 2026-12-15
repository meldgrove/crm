import { eq, sql } from "drizzle-orm";
import { WEBHOOK_HEADERS, WEBHOOK_TEST_TOPIC } from "@crm/shared/webhooks";
import { getDb } from "../../db/client";
import { webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import { decryptSecret } from "../../core/crypto";
import { logger } from "../../logger";
import { config } from "../../config";
import { networkPolicy, postToTarget, RefusedTargetError, resolveTarget } from "./network";
import { signWebhook } from "./signature";
import { quotedParts, readUrl } from "./url";

/** Failed deliveries in a row (each after all its attempts) that disable a subscription. */
export const FAILURE_THRESHOLD = 20;

/** Characters of the receiver's response body kept with a delivery. */
export const RESPONSE_BODY_LIMIT = 4096;

/** Seconds a receiver has to answer one attempt. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * The exact bytes sent: `{ id, topic, createdAt, data }` in that order. The
 * stored payload never changes, so retries and redeliveries send the same body.
 */
export function deliveryBody(payload: unknown): string {
  const { id, topic, createdAt, data } = (payload ?? {}) as Record<string, unknown>;
  return JSON.stringify({ id, topic, createdAt, data });
}

export type AttemptOutcome =
  /** Delivered (2xx). */
  | "succeeded"
  /** Failed; another attempt follows. */
  | "retry"
  /** Failed for good: attempts exhausted, refused target, or the webhook is off. */
  | "failed"
  /** Nothing to do: the delivery is gone or already succeeded. */
  | "skipped";

export type AttemptResult = { outcome: AttemptOutcome; responseStatus: number | null; error: string | null };

/** PostgreSQL text can't hold NUL: storing a receiver's answer with one would fail and resend the event. */
function withoutNul(text: string): string {
  return text.replaceAll("\u0000", "");
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ECONNREFUSED") return "Connection refused";
    if (code === "ECONNRESET") return "Connection reset by the receiver";
    if (code?.startsWith("ERR_TLS") || code?.includes("CERT")) return `TLS error: ${error.message}`;
    return error.message.slice(0, 500);
  }
  return "The request failed";
}

/**
 * Makes one delivery attempt and records it. Signs the stored body with the
 * subscription's secret and the current time, so every attempt carries a
 * fresh timestamp. Test deliveries never count towards disabling.
 *
 * `finalAttempt`: a failure is final (no retry follows). `force`: deliver even
 * when the webhook is paused or disabled (the "Send test event" button).
 */
export async function attemptDelivery(
  deliveryId: string,
  options: { finalAttempt: boolean; force?: boolean },
): Promise<AttemptResult> {
  const db = getDb();
  const [row] = await db
    .select({ delivery: webhookDeliveries, subscription: webhookSubscriptions })
    .from(webhookDeliveries)
    .innerJoin(webhookSubscriptions, eq(webhookSubscriptions.id, webhookDeliveries.subscriptionId))
    .where(eq(webhookDeliveries.id, deliveryId));
  if (!row || row.delivery.status === "succeeded") {
    return { outcome: "skipped", responseStatus: null, error: null };
  }
  const { delivery, subscription } = row;
  const data = (
    delivery.payload as {
      data?: {
        entityType?: string;
        type?: string;
        related?: { type?: string };
        metadata?: { meetingId?: unknown };
      };
    } | null
  )?.data;
  if (
    delivery.topic.startsWith("meeting.") ||
    (delivery.topic === "activity.created" &&
      (data?.entityType === "meeting" ||
        data?.type === "meeting" ||
        data?.related?.type === "meeting" ||
        data?.metadata?.meetingId !== undefined))
  ) {
    return { outcome: "skipped", responseStatus: null, error: null };
  }

  if (!options.force && (!subscription.isActive || subscription.disabledAt)) {
    const error = subscription.disabledAt
      ? "Not sent: the webhook is disabled after repeated failures"
      : "Not sent: the webhook is paused";
    await db
      .update(webhookDeliveries)
      .set({ status: "failed", lastError: error, updatedAt: new Date() })
      .where(eq(webhookDeliveries.id, deliveryId));
    return { outcome: "failed", responseStatus: null, error };
  }

  const body = deliveryBody(delivery.payload);
  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;
  let permanent = false;
  try {
    const url = readUrl(subscription.url);
    if (url === null) {
      throw new Error("The webhook's URL can't be read with this ENCRYPTION_KEY: enter it again");
    }
    const target = await resolveTarget(url, networkPolicy());
    const timestamp = Math.floor(Date.now() / 1000);
    const response = await postToTarget(
      target,
      {
        "content-type": "application/json",
        "user-agent": `${config().APP_NAME.replace(/[^\x20-\x7e]/g, "")} Webhooks/1`,
        [WEBHOOK_HEADERS.id]: delivery.eventId,
        [WEBHOOK_HEADERS.topic]: delivery.topic,
        [WEBHOOK_HEADERS.timestamp]: String(timestamp),
        [WEBHOOK_HEADERS.signature]: signWebhook(
          decryptSecret(subscription.secretEncrypted),
          timestamp,
          body,
        ),
      },
      body,
      // More than is kept: a path quoted at the cut is then complete.
      { timeoutMs: DELIVERY_TIMEOUT_MS, maxResponseBytes: 2 * RESPONSE_BODY_LIMIT },
    );
    responseStatus = response.status;
    responseBody = quotedParts(url)
      .reduce((text, part) => text.replaceAll(part, "***"), withoutNul(response.body))
      .slice(0, RESPONSE_BODY_LIMIT);
    if (response.status < 200 || response.status >= 300) {
      error =
        response.status >= 300 && response.status < 400
          ? `The receiver answered HTTP ${response.status}; redirects are not followed`
          : `The receiver answered HTTP ${response.status}`;
    }
  } catch (cause) {
    permanent = cause instanceof RefusedTargetError;
    error = withoutNul(describe(cause));
  }

  const succeeded = error === null;
  const final = succeeded || permanent || options.finalAttempt;
  const counts = delivery.topic !== WEBHOOK_TEST_TOPIC;
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(webhookDeliveries)
      .set({
        status: succeeded ? "succeeded" : final ? "failed" : "pending",
        attempts: sql`${webhookDeliveries.attempts} + 1`,
        responseStatus,
        responseBody,
        lastError: error,
        deliveredAt: succeeded ? now : null,
        updatedAt: now,
      })
      .where(eq(webhookDeliveries.id, deliveryId));
    if (!counts) return;
    if (succeeded) {
      await tx
        .update(webhookSubscriptions)
        .set({ consecutiveFailures: 0 })
        .where(eq(webhookSubscriptions.id, subscription.id));
    } else if (final) {
      const [updated] = await tx
        .update(webhookSubscriptions)
        .set({
          consecutiveFailures: sql`${webhookSubscriptions.consecutiveFailures} + 1`,
          disabledAt: sql`case when ${webhookSubscriptions.consecutiveFailures} + 1 >= ${FAILURE_THRESHOLD}
            then coalesce(${webhookSubscriptions.disabledAt}, now()) else ${webhookSubscriptions.disabledAt} end`,
        })
        .where(eq(webhookSubscriptions.id, subscription.id))
        .returning({ disabledAt: webhookSubscriptions.disabledAt });
      if (updated?.disabledAt && !subscription.disabledAt) {
        logger.warn({ subscriptionId: subscription.id }, "webhook disabled after repeated failed deliveries");
      }
    }
  });
  return { outcome: succeeded ? "succeeded" : final ? "failed" : "retry", responseStatus, error };
}
