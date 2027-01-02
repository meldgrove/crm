import { index, inet, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { newestFirst } from "./columns";

/** Organization-wide settings (src/modules/settings): one JSON value per key. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Append-only history of changes and security events. Record changes carry
 * the changed fields as `{ field: [before, after] }`.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** `record` for data changes, `security` for sign-ins, roles, keys, sharing. */
    category: text("category").notNull().default("record"),
    /** e.g. `create`, `update`, `delete`, `restore`, `user.role_changed`, `sign_in`. */
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    changes: jsonb("changes").$type<Record<string, unknown>>().notNull().default({}),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    actorLabel: text("actor_label"),
    /** For security events: the user the event is about. */
    subjectUserId: uuid("subject_user_id"),
    ipAddress: inet("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_audit_entity").on(table.entityType, table.entityId, newestFirst(table.createdAt)),
    index("idx_audit_created").on(newestFirst(table.createdAt), newestFirst(table.id)),
    index("idx_audit_category").on(table.category, newestFirst(table.createdAt), newestFirst(table.id)),
  ],
);

/** In-app notifications for one user. */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_notifications_user").on(table.userId, newestFirst(table.createdAt)),
    index("idx_notifications_unread")
      .on(table.userId)
      .where(sql`${table.readAt} is null`),
  ],
);

/** Fixed-window request counters shared by every process (src/http/rate-limit.ts). */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("idx_rate_limit_reset").on(table.resetAt)],
);
