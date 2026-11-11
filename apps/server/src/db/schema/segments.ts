import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { FilterState } from "@crm/shared/filters";
import { users } from "./auth";
import { teams } from "./identity";
import { contacts } from "./contacts";
import { timestamps } from "./columns";

/** A set of contacts: static (explicit members) or dynamic (a saved filter). */
export const segments = pgTable(
  "segments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    type: text("type", { enum: ["static", "dynamic"] }).notNull(),
    filters: jsonb("filters").$type<FilterState>(),
    /** Last computed size, for lists. */
    memberCount: integer("member_count").notNull().default(0),
    countedAt: timestamp("counted_at", { withTimezone: true }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    ...timestamps(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_segments_name")
      .on(table.name)
      .where(sql`${table.deletedAt} is null`),
  ],
);

export const segmentMembers = pgTable(
  "segment_members",
  {
    segmentId: uuid("segment_id")
      .notNull()
      .references(() => segments.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.segmentId, table.contactId] }),
    index("idx_segment_members_contact").on(table.contactId),
  ],
);
