import { z } from "zod";
import { WEBHOOK_SUBSCRIBABLE } from "../webhooks";

/**
 * `active`: receives events. `paused`: switched off by an administrator.
 * `disabled`: switched off after too many failed deliveries; enable it again
 * once the receiver works.
 */
export const WEBHOOK_STATUSES = ["active", "paused", "disabled"] as const;
export type WebhookStatus = (typeof WEBHOOK_STATUSES)[number];

export const WEBHOOK_DELIVERY_STATUSES = ["pending", "succeeded", "failed"] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const webhookSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    /**
     * The receiver's server, e.g. `https://hooks.example.org`; the URL is
     * write-only. Null: it was encrypted with another ENCRYPTION_KEY and has to
     * be entered again.
     */
    urlHint: z.string().nullable(),
    /** Topics, or `*` for every topic. */
    topics: z.array(z.string()),
    /** False while paused by an administrator. */
    isActive: z.boolean(),
    status: z.enum(WEBHOOK_STATUSES),
    /** Failed deliveries in a row (each after all its attempts). */
    consecutiveFailures: z.number().int(),
    /** The webhook is disabled when `consecutiveFailures` reaches this. */
    failureThreshold: z.number().int(),
    disabledAt: z.iso.datetime().nullable(),
    lastDelivery: z
      .object({
        status: z.enum(WEBHOOK_DELIVERY_STATUSES),
        responseStatus: z.number().int().nullable(),
        createdAt: z.iso.datetime(),
      })
      .nullable(),
    createdBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "Webhook" });
export type Webhook = z.infer<typeof webhookSchema>;

export const webhookListSchema = z.object({ items: z.array(webhookSchema) }).meta({ id: "WebhookList" });
export type WebhookList = z.infer<typeof webhookListSchema>;

const topicsInput = z
  .array(z.enum(WEBHOOK_SUBSCRIBABLE))
  .min(1, "Choose at least one topic")
  .max(WEBHOOK_SUBSCRIBABLE.length);

export const createWebhookSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    /** An https URL (see docs/webhooks.md for the network rules). */
    url: z.string().trim().min(1).max(2000),
    topics: topicsInput,
    isActive: z.boolean().optional(),
  })
  .meta({ id: "CreateWebhook" });
export type CreateWebhook = z.infer<typeof createWebhookSchema>;

export const updateWebhookSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    /** Leaving it out keeps the saved URL. */
    url: z.string().trim().min(1).max(2000).optional(),
    topics: topicsInput.optional(),
    isActive: z.boolean().optional(),
  })
  .meta({ id: "UpdateWebhook" });
export type UpdateWebhook = z.infer<typeof updateWebhookSchema>;

/** Creating a webhook or rotating its secret: the only times the secret is returned. */
export const webhookWithSecretSchema = z
  .object({ webhook: webhookSchema, secret: z.string() })
  .meta({ id: "WebhookWithSecret" });
export type WebhookWithSecret = z.infer<typeof webhookWithSecretSchema>;

export const webhookDeliverySchema = z
  .object({
    id: z.uuid(),
    webhookId: z.uuid(),
    /** The event id (`x-webhook-id`): the same for every attempt and redelivery. */
    eventId: z.uuid(),
    topic: z.string(),
    status: z.enum(WEBHOOK_DELIVERY_STATUSES),
    attempts: z.number().int(),
    /** HTTP status of the last attempt; null when no response arrived. */
    responseStatus: z.number().int().nullable(),
    lastError: z.string().nullable(),
    createdAt: z.iso.datetime(),
    /** When the last attempt finished. */
    updatedAt: z.iso.datetime(),
    deliveredAt: z.iso.datetime().nullable(),
  })
  .meta({ id: "WebhookDelivery" });
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;

export const webhookDeliveryDetailSchema = webhookDeliverySchema
  .extend({
    /** The JSON body sent: `{ id, topic, createdAt, data }`. */
    payload: z.record(z.string(), z.unknown()),
    /** The start of the receiver's last response body. */
    responseBody: z.string().nullable(),
    /** When the next automatic attempt runs, for pending deliveries. */
    nextAttemptAt: z.iso.datetime().nullable(),
  })
  .meta({ id: "WebhookDeliveryDetail" });
export type WebhookDeliveryDetail = z.infer<typeof webhookDeliveryDetailSchema>;

export const webhookDeliveryListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(WEBHOOK_DELIVERY_STATUSES).optional(),
});
export type WebhookDeliveryListQuery = z.infer<typeof webhookDeliveryListQuerySchema>;

export const webhookDeliveryListSchema = z
  .object({
    items: z.array(webhookDeliverySchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .meta({ id: "WebhookDeliveryList" });
export type WebhookDeliveryList = z.infer<typeof webhookDeliveryListSchema>;
