import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { ImportRowResult } from "@crm/shared/api/imports";
import { users } from "./auth";
import { newestFirst } from "./columns";

/** A record of each CSV import, for the admin page. */
export const importRuns = pgTable(
  "import_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    source: text("source"),
    fileName: text("file_name"),
    status: text("status", { enum: ["running", "completed", "failed"] })
      .notNull()
      .default("running"),
    totalRows: integer("total_rows").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    unchangedCount: integer("unchanged_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [index("idx_import_runs_created").on(newestFirst(table.createdAt))],
);

/** A source ID stays reserved even when the target is soft-deleted. */
export const importIdentities = pgTable(
  "import_identities",
  {
    source: text("source").notNull(),
    entityType: text("entity_type").notNull(),
    externalId: text("external_id").notNull(),
    recordId: uuid("record_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.entityType, table.externalId] }),
    index("idx_import_identities_record").on(table.recordId),
  ],
);

/** Commit receipts only. Never store CSV rows or before/after previews here. */
export const importReceipts = pgTable(
  "import_receipts",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => importRuns.id, { onDelete: "cascade" }),
    row: integer("row").notNull(),
    fingerprint: text("fingerprint").notNull(),
    result: jsonb("result").$type<ImportRowResult>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.row] })],
);
