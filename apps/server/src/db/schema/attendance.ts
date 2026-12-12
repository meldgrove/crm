import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { contacts } from "./contacts";
import { teams } from "./identity";
import { timestamps } from "./columns";

const issue = () => text("issue", { enum: ["credentials", "report", "unavailable"] });
/** An installation has an immutable identity. Disconnecting purges its evidence. */
export const attendanceSources = pgTable("attendance_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider", { enum: ["event", "zoom"] })
    .notNull()
    .unique(),
  account: text("account").notNull(),
  clientId: text("client_id"),
  secret: text("secret").notNull(),
  webhookSecret: text("webhook_secret"),
  meetingIds: text("meeting_ids").array().notNull().default([]),
  cursor: text("cursor").notNull().default("0"),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  issue: issue(),
  version: integer("version").notNull().default(1),
});
export const attendanceOccurrences = pgTable(
  "attendance_occurrences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => attendanceSources.id, { onDelete: "cascade" }),
    ref: text("ref").notNull(),
    meetingId: text("meeting_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    sourceUrl: text("source_url").notNull(),
    title: text("title"),
    audience: text("audience", { enum: ["admins", "team"] }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    // Only a Zoom occurrence can point to an Event occurrence, one to one.
    eventOccurrenceId: uuid("event_occurrence_id")
      .unique()
      .references((): AnyPgColumn => attendanceOccurrences.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    issue: issue(),
    reportVersion: integer("report_version").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    retryAt: timestamp("retry_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("attendance_occurrence_source").on(t.sourceId, t.ref),
    index("attendance_report_due").on(t.retryAt),
  ],
);
export const attendanceEvidence = pgTable(
  "attendance_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurrenceId: uuid("occurrence_id")
      .notNull()
      .references(() => attendanceOccurrences.id, { onDelete: "cascade" }),
    participantRef: text("participant_ref").notNull(),
    revision: integer("revision").notNull(),
    version: integer("version").notNull().default(1),
    state: text("state", { enum: ["pending", "linked", "dismissed", "withdrawn"] }).notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    // Only unresolved rows retain the encrypted email. No display names or meeting details.
    email: text("email"),
    emailHash: text("email_hash"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("attendance_participant").on(t.occurrenceId, t.participantRef),
    index("attendance_contact").on(t.contactId),
    index("attendance_ref").on(t.participantRef),
  ],
);
