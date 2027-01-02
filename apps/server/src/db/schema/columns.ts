import type { ExtraConfigColumn } from "drizzle-orm/pg-core";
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

/**
 * An index column for a query that sorts with `desc()`. PostgreSQL uses an
 * index for a sort only when both agree on where nulls go, also for columns
 * without nulls: `desc()` in a query puts them first, `.desc()` in an index
 * last. (The record lists sort `desc nulls last`; their indexes use `.desc()`.)
 */
export const newestFirst = (column: ExtraConfigColumn) => column.desc().nullsFirst();

/** Folded, lowercase text of every searchable field (maintained by the record services). */
export const searchText = () => ({
  searchText: text("search_text").notNull().default(""),
});
