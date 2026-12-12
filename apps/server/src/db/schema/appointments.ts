import { boolean, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

// Frozen at upgrade. No live foreign keys — later contact merges, staff changes
// or deletes must never change the historical records or widen their audience.
export const appointmentArchive = pgTable(
  "appointment_archive",
  {
    id: uuid("id").primaryKey(),
    original: jsonb("original")
      .$type<{
        title: string;
        description: string | null;
        notes: string | null;
        status: string;
        location: string | null;
        deal_id: string | null;
      }>()
      .notNull(),
    startAt: timestamp("start_at", { withTimezone: true }),
    endAt: timestamp("end_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    readerIds: uuid("reader_ids").array().notNull(),
    directIds: uuid("direct_ids").array().notNull(),
    teamIds: uuid("team_ids").array().notNull(),
    organizationWide: boolean("organization_wide").notNull(),
  },
  (table) => [index("idx_appointment_archive_readers").using("gin", table.readerIds)],
);

// Includes the exact original links, permissions, activity and delivery records.
// The app can read only the explicitly selected note and link fields.
export const appointmentRecords = pgTable(
  "appointment_archive_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appointmentId: uuid("appointment_id"),
    kind: text("kind").notNull(),
    original: jsonb("original").$type<Record<string, unknown>>().notNull(),
  },
  (table) => [index("idx_appointment_archive_records_link").on(table.appointmentId, table.kind)],
);

// Only accepted writes. Keep the receipt even after a contact is deleted,
// without duplicating the activity text or holding a link to the source.
export const meetingActivityReceipts = pgTable(
  "meeting_activity_receipts",
  {
    installation: text("installation").notNull(),
    userId: uuid("user_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    digest: text("digest").notNull(),
    activityId: uuid("activity_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.installation, table.userId, table.operationId] })],
);
