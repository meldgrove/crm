import { integer, text, timestamp } from "drizzle-orm/pg-core";

/** `created_at` / `updated_at`, both set by the database on insert. */
export const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Who created and last edited a record (see @crm/shared/attribution). Labels
 * are snapshots and never rewritten.
 */
export const attribution = () => ({
  createdByKind: text("created_by_kind").notNull().default("unknown"),
  createdById: text("created_by_id"),
  createdByLabel: text("created_by_label"),
  updatedByKind: text("updated_by_kind").notNull().default("unknown"),
  updatedById: text("updated_by_id"),
  updatedByLabel: text("updated_by_label"),
});

/** Soft delete and optimistic concurrency for core records. */
export const recordLifecycle = () => ({
  /** Increments on every write; edits send the version they started from. */
  version: integer("version").notNull().default(1),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/** Folded, lowercase text of every searchable field (maintained by the record services). */
export const searchText = () => ({
  searchText: text("search_text").notNull().default(""),
});
