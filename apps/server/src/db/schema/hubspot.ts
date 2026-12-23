import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  hubSpotObjects,
  hubSpotStage,
  type Reconciliation,
  type HubSpotReceipt,
  type HubSpotIssue,
  type HubSpotObject,
} from "@crm/shared/api/hubspot";
import { users } from "./auth";

export const hubSpotRuns = pgTable(
  "hubspot_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    hubId: text("hub_id").notNull(),
    adminId: uuid("admin_id").references(() => users.id, { onDelete: "set null" }),
    started: timestamp("started", { withTimezone: true }).notNull().defaultNow(),
    stage: text("stage", { enum: hubSpotStage }).notNull().default("companies"),
    secret: text("secret"),
    owners: jsonb("owners").$type<Record<string, string>>().notNull(),
    properties: jsonb("properties")
      .$type<Record<HubSpotObject, string[]> & { subscriptions?: Record<string, string> }>()
      .notNull(),
    reconciliation: jsonb("reconciliation").$type<Reconciliation>(),
    cursor: text("cursor"),
    step: integer("step").notNull().default(0),
    /** Since when the administrator's access can't be confirmed. Null while the import goes on. */
    waitingSince: timestamp("waiting_since", { withTimezone: true }),
    created: integer("created").notNull().default(0),
    matched: integer("matched").notNull().default(0),
    review: integer("review").notNull().default(0),
  },
  (t) => [
    uniqueIndex("idx_hubspot_running")
      .on(sql`(1)`)
      .where(sql`${t.secret} is not null`),
  ],
);
export type HubSpotRunRow = typeof hubSpotRuns.$inferSelect;

// The same numeric record ID can belong to different accounts and object types.
export const hubSpotLinks = pgTable(
  "hubspot_links",
  {
    hubId: text("hub_id").notNull(),
    object: text("object", { enum: hubSpotObjects }).notNull(),
    sourceId: text("source_id").notNull(),
    recordId: uuid("record_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.hubId, t.object, t.sourceId] }),
    // Not unique: after a merge, two source records lead to the kept one.
    index("idx_hubspot_record").on(t.recordId),
  ],
);

export const hubSpotIssues = pgTable(
  "hubspot_issues",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => hubSpotRuns.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    issue: jsonb("issue").$type<HubSpotIssue>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.position] })],
);

// No source profile, addresses, free text or provider credentials.
export const hubSpotReceipts = pgTable(
  "hubspot_receipts",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => hubSpotRuns.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    receipt: jsonb("receipt").$type<HubSpotReceipt>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.position] })],
);
