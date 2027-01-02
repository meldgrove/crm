import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { teams } from "./identity";
import { organizations } from "./organizations";
import { contacts } from "./contacts";
import { attribution, newestFirst, recordLifecycle, searchText, timestamps } from "./columns";

export const pipelines = pgTable("pipelines", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  displayOrder: integer("display_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps(),
});

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pipelineId: uuid("pipeline_id")
      .notNull()
      .references(() => pipelines.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    displayOrder: integer("display_order").notNull().default(0),
    /** Default win probability in percent for deals in this stage. */
    probability: integer("probability"),
    color: text("color").notNull().default("gray"),
    /** `won` and `lost` stages close a deal. */
    kind: text("kind", { enum: ["open", "won", "lost"] })
      .notNull()
      .default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_pipeline_stages_pipeline").on(table.pipelineId, table.displayOrder)],
);

export const deals = pgTable(
  "deals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description"),
    amount: numeric("amount", { precision: 15, scale: 2 }),
    currency: text("currency").notNull(),
    probability: integer("probability"),
    expectedCloseDate: date("expected_close_date"),
    closedAt: date("closed_at"),
    pipelineId: uuid("pipeline_id")
      .notNull()
      .references(() => pipelines.id),
    stageId: uuid("stage_id")
      .notNull()
      .references(() => pipelineStages.id),
    stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }).notNull().defaultNow(),
    /** Order of the deal's card within its stage on the board (ascending). */
    position: doublePrecision("position").notNull().default(0),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    ...attribution(),
    ...searchText(),
    ...recordLifecycle(),
    ...timestamps(),
  },
  (table) => [
    index("idx_deals_pipeline_stage")
      .on(table.pipelineId, table.stageId)
      .where(sql`${table.deletedAt} is null`),
    index("idx_deals_stage_position")
      .on(table.stageId, table.position, newestFirst(table.updatedAt), table.id)
      .where(sql`${table.deletedAt} is null`),
    // Won and lost stages on the board: last closed first.
    index("idx_deals_stage_changed")
      .on(table.stageId, newestFirst(table.stageChangedAt), table.id)
      .where(sql`${table.deletedAt} is null`),
    index("idx_deals_search").using("gin", sql`${table.searchText} gin_trgm_ops`),
    index("idx_deals_updated")
      .on(table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    index("idx_deals_org").on(table.organizationId),
    // Also counts, and the start page: a person's records, last changed first.
    index("idx_deals_owner")
      .on(table.ownerId, table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    // The start page: a person's next deals.
    index("idx_deals_owner_next")
      .on(table.ownerId, table.expectedCloseDate, table.createdAt, table.id)
      .where(sql`${table.deletedAt} is null`),
    index("idx_deals_team").on(table.teamId),
    index("idx_deals_expected_close").on(table.expectedCloseDate),
    index("idx_deals_tags").using("gin", table.tags),
    index("idx_deals_custom").using("gin", table.customFields),
  ],
);

export const dealContacts = pgTable(
  "deal_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    role: text("role"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_deal_contacts_unique").on(table.dealId, table.contactId),
    index("idx_deal_contacts_contact").on(table.contactId),
  ],
);

export const dealStageHistory = pgTable(
  "deal_stage_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    fromStageId: uuid("from_stage_id").references(() => pipelineStages.id, { onDelete: "set null" }),
    toStageId: uuid("to_stage_id").references(() => pipelineStages.id, { onDelete: "set null" }),
    /** Stage names when the change happened; shown after a stage is deleted. */
    fromStageName: text("from_stage_name"),
    toStageName: text("to_stage_name"),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    actorLabel: text("actor_label"),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_deal_stage_history_deal").on(table.dealId, table.changedAt)],
);
