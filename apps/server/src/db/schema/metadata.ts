import {
  boolean,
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
import { sql } from "drizzle-orm";
import type { FieldOption, FieldValidation } from "@crm/shared/custom-fields";
import type { FilterState } from "@crm/shared/filters";
import { customFieldType } from "./enums";
import { users } from "./auth";
import { teams } from "./identity";
import { timestamps } from "./columns";

export const propertyGroups = pgTable(
  "property_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    name: text("name").notNull(),
    displayOrder: integer("display_order").notNull().default(0),
    ...timestamps(),
  },
  (table) => [uniqueIndex("idx_property_groups_name").on(table.entityType, table.name)],
);

export const customFieldDefinitions = pgTable(
  "custom_field_definitions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    /** Permanent: stored values, views and filters reference it. */
    key: text("key").notNull(),
    label: text("label").notNull(),
    description: text("description"),
    type: customFieldType("type").notNull(),
    options: jsonb("options").$type<FieldOption[]>().notNull().default([]),
    validation: jsonb("validation").$type<FieldValidation>().notNull().default({}),
    isRequired: boolean("is_required").notNull().default(false),
    isFilterable: boolean("is_filterable").notNull().default(true),
    isSearchable: boolean("is_searchable").notNull().default(false),
    isVisibleInTable: boolean("is_visible_in_table").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    groupId: uuid("group_id").references(() => propertyGroups.id, { onDelete: "set null" }),
    displayOrder: integer("display_order").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [uniqueIndex("idx_custom_fields_key").on(table.entityType, table.key)],
);

/** Tag names with a colour. Records store tag names in a `tags` array. */
export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    color: text("color").notNull().default("gray"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("idx_tags_name").on(sql`lower(${table.name})`)],
);

export type ViewColumn = { key: string; width?: number };
export type ViewSort = { field: string; direction: "asc" | "desc" };

/** A named list configuration: filters, columns, sort. Shared views are visible to everyone. */
export const savedViews = pgTable(
  "saved_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    name: text("name").notNull(),
    filters: jsonb("filters").$type<FilterState>().notNull(),
    columns: jsonb("columns").$type<ViewColumn[]>().notNull().default([]),
    sort: jsonb("sort").$type<ViewSort | null>(),
    /** Free-form list settings, e.g. the deal board's pipeline. */
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    isShared: boolean("is_shared").notNull().default(false),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [index("idx_saved_views_entity").on(table.entityType, table.ownerId)],
);

/** A person's default view per list. */
export const savedViewDefaults = pgTable(
  "saved_view_defaults",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    viewId: uuid("view_id")
      .notNull()
      .references(() => savedViews.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.entityType] })],
);
