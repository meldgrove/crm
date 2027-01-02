import { integer, primaryKey, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { newestFirst } from "./columns";

export const ACTIVITY_TYPES = [
  "note",
  "call",
  "attendance",
  "meeting",
  "email",
  "stage_change",
  "form_submission",
  "mailing",
  "system",
] as const;

/**
 * Timeline entries of a record. Notes and calls are written by people; the
 * other types are written by the services that cause them.
 */
export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    type: text("type", { enum: ACTIVITY_TYPES }).notNull(),
    title: text("title"),
    body: text("body"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    /** The related record, if any. */
    relatedType: text("related_type"),
    relatedId: uuid("related_id"),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    actorLabel: text("actor_label"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_activities_entity")
      .on(table.entityType, table.entityId, newestFirst(table.occurredAt))
      .where(sql`${table.deletedAt} is null`),
    index("idx_activities_related").on(table.relatedType, table.relatedId),
    // The latest entries across records (the start page's recent activity).
    index("idx_activities_recent")
      .on(newestFirst(table.occurredAt), newestFirst(table.id))
      .where(sql`${table.deletedAt} is null`),
  ],
);

/** Reporting after anonymization. No per-person rows, links, exact dates or free text. */
export const anonymousActivityTotals = pgTable(
  "anonymous_activity_totals",
  {
    year: integer("year").notNull(),
    kind: text("kind").notNull(),
    count: integer("count").notNull(),
  },
  (table) => [primaryKey({ columns: [table.year, table.kind] })],
);
