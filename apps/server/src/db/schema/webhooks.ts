import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { timestamps, newestFirst } from "./columns";

/** An HTTPS endpoint that receives signed JSON events. */
export const webhookSubscriptions = pgTable("webhook_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** Encrypted; up to 0.2.3 the URL itself (modules/webhooks/url.ts). */
  url: text("url").notNull(),
  secretEncrypted: text("secret_encrypted").notNull(),
  topics: text("topics")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  isActive: boolean("is_active").notNull().default(true),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  /** Set when too many consecutive failures disabled the subscription. */
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  ...timestamps(),
});

/** One event for one subscription. Retries keep the event id and body. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").notNull(),
    topic: text("topic").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status", { enum: ["pending", "succeeded", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("idx_webhook_deliveries_event").on(table.eventId, table.subscriptionId),
    index("idx_webhook_deliveries_subscription").on(table.subscriptionId, newestFirst(table.createdAt)),
  ],
);
