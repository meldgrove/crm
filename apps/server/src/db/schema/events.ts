import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { contacts } from "./contacts";

const instant = (name: string) => timestamp(name, { withTimezone: true });
const id = () => uuid("id").defaultRandom().primaryKey();

export const crmEvents = pgTable(
  "crm_events",
  {
    id: id(),
    owner: uuid("owner")
      .notNull()
      .references(() => users.id),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    visibility: text("visibility").notNull(),
    status: text("status").notNull().default("draft"),
    question: text("question").notNull().default(""),
    fields: jsonb("fields").notNull().default([]),
    revision: integer("revision").notNull().default(1),
    created: instant("created").notNull().defaultNow(),
    reminderHours: integer("reminder_hours").notNull().default(24),
    rsvpHours: integer("rsvp_hours").notNull().default(0),
  },
  (t) => [
    index("crm_events_owner").on(t.owner),
    check("crm_events_status", sql`${t.status} in ('draft','published','completed','cancelled')`),
    check("crm_events_visibility", sql`${t.visibility} in ('public','invitation')`),
  ],
);

export const eventOccurrences = pgTable(
  "event_occurrences",
  {
    id: id(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => crmEvents.id),
    title: text("title").notNull(),
    starts: instant("starts").notNull(),
    ends: instant("ends").notNull(),
    capacity: integer("capacity").notNull(),
    location: text("location").notNull().default(""),
    meetingUrl: text("meeting_url").notNull().default(""),
  },
  (t) => [
    index("event_occurrences_event").on(t.eventId),
    check("event_occurrences_valid", sql`${t.capacity}>0 and ${t.ends}>${t.starts}`),
  ],
);

// Registration snapshots belong to the organiser. Access to the contact is a separate decision.
export const eventParticipants = pgTable(
  "event_participants",
  {
    id: id(),
    occurrenceId: uuid("occurrence_id")
      .notNull()
      .references(() => eventOccurrences.id),
    contactId: uuid("contact_id").references(() => contacts.id),
    email: text("email"),
    name: text("name").notNull().default(""),
    answer: text("answer").notNull().default(""),
    answers: jsonb("answers").notNull().default({}),
    state: text("state").notNull(),
    joined: instant("joined").notNull().defaultNow(),
    revision: integer("revision").notNull().default(1),
    linkSecret: uuid("link_secret").notNull().defaultRandom(),
  },
  (t) => [
    uniqueIndex("event_participant_address").on(t.occurrenceId, t.email),
    index("event_participant_contact").on(t.contactId),
    index("event_participant_seats").on(t.occurrenceId, t.state, t.joined),
    check(
      "event_participant_state",
      sql`${t.state} in ('pending','invited','registered','waitlisted','cancelled','attended','no_show')`,
    ),
  ],
);

export const eventDeliveries = pgTable(
  "event_deliveries",
  {
    id: id(),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => eventParticipants.id),
    revision: integer("revision").notNull(),
    kind: text("kind").notNull(),
    calendar: boolean("calendar").notNull().default(false),
    due: instant("due").notNull(),
    sent: instant("sent"),
    sending: instant("sending"),
    attempts: integer("attempts").notNull().default(0),
    skipped: boolean("skipped").notNull().default(false),
  },
  (t) => [
    uniqueIndex("event_delivery_once").on(t.participantId, t.revision, t.kind),
    index("event_delivery_due")
      .on(t.due)
      .where(sql`${t.sent} is null and not ${t.skipped}`),
    check(
      "event_delivery_kind",
      sql`${t.kind} in ('pending','invited','registered','waitlisted','reminder','rsvp','cancelled','updated')`,
    ),
  ],
);
