import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { teams } from "./identity";
import { contacts } from "./contacts";
import { organizations } from "./organizations";
import { deals } from "./deals";
import { attribution, recordLifecycle, searchText, timestamps } from "./columns";

export const meetings = pgTable(
  "meetings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status", { enum: ["planned", "completed", "cancelled"] })
      .notNull()
      .default("planned"),
    startAt: timestamp("start_at", { withTimezone: true }),
    endAt: timestamp("end_at", { withTimezone: true }),
    location: text("location"),
    meetingUrl: text("meeting_url"),
    notes: text("notes"),
    dealId: uuid("deal_id").references(() => deals.id, { onDelete: "set null" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    ...attribution(),
    ...searchText(),
    ...recordLifecycle(),
    ...timestamps(),
  },
  (table) => [
    index("idx_meetings_start")
      .on(table.startAt.desc())
      .where(sql`${table.deletedAt} is null`),
    index("idx_meetings_search").using("gin", sql`${table.searchText} gin_trgm_ops`),
    index("idx_meetings_owner").on(table.ownerId),
    index("idx_meetings_team").on(table.teamId),
    index("idx_meetings_deal").on(table.dealId),
  ],
);

export const meetingParticipants = pgTable(
  "meeting_participants",
  {
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_meeting_participants_unique").on(table.meetingId, table.contactId),
    index("idx_meeting_participants_contact").on(table.contactId),
  ],
);

export const meetingOrganizations = pgTable(
  "meeting_organizations",
  {
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_meeting_organizations_unique").on(table.meetingId, table.organizationId),
    index("idx_meeting_organizations_org").on(table.organizationId),
  ],
);
