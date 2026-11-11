/** Topics an automation webhook can subscribe to. `*` subscribes to all. */
export const WEBHOOK_TOPICS = [
  "contact.created",
  "contact.updated",
  "contact.deleted",
  "contact.merged",
  "organization.created",
  "organization.updated",
  "organization.deleted",
  "deal.created",
  "deal.updated",
  "deal.stage_changed",
  "deal.deleted",
  "meeting.created",
  "meeting.updated",
  "meeting.deleted",
  "event.created",
  "event.updated",
  "event.deleted",
  "event.registration_created",
  "event.registration_updated",
  "form.submission_created",
  "mailing.sent",
  "activity.created",
] as const;
export type WebhookTopic = (typeof WEBHOOK_TOPICS)[number];

/** A subscription to `*` receives every topic, including topics added later. */
export const WEBHOOK_WILDCARD = "*";

/** Sent by "Send test event" to one webhook. It cannot be subscribed to. */
export const WEBHOOK_TEST_TOPIC = "webhook.test";

/** Every topic a delivery can carry. */
export type WebhookDeliveryTopic = WebhookTopic | typeof WEBHOOK_TEST_TOPIC;

/** What a webhook can subscribe to: a topic or the wildcard. */
export const WEBHOOK_SUBSCRIBABLE = [WEBHOOK_WILDCARD, ...WEBHOOK_TOPICS] as const;
export type WebhookSubscribable = (typeof WEBHOOK_SUBSCRIBABLE)[number];

/** True when a subscription's topics include `topic` (directly or through `*`). */
export function webhookMatches(topics: readonly string[], topic: string): boolean {
  return topics.includes(WEBHOOK_WILDCARD) || topics.includes(topic);
}

/** Request headers of every delivery (lowercase). */
export const WEBHOOK_HEADERS = {
  /** The event id; the same for retries and redeliveries. Deduplicate by it. */
  id: "x-webhook-id",
  topic: "x-webhook-topic",
  /** Unix seconds when this attempt was signed. */
  timestamp: "x-webhook-timestamp",
  /** `sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>` */
  signature: "x-webhook-signature",
} as const;

/** Receivers should reject deliveries whose timestamp is further away than this. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
