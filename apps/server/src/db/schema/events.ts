import {
  boolean,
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
import { apiKeys, teams } from "./identity";
import { contacts } from "./contacts";
import { segments } from "./segments";
import { emailTemplates, mailings } from "./email";
import { attribution, recordLifecycle, searchText, timestamps } from "./columns";

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    /** URL name of the public page. Unique among active events. */
    slug: text("slug").notNull(),
    summary: text("summary"),
    /** Sanitized HTML. */
    description: text("description"),
    eventType: text("event_type"),
    status: text("status", { enum: ["draft", "published", "cancelled", "completed"] })
      .notNull()
      .default("draft"),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }),
    timeZone: text("time_zone").notNull(),
    locale: text("locale").notNull().default("en"),
    locationName: text("location_name"),
    locationAddress: text("location_address"),
    isOnline: boolean("is_online").notNull().default(false),
    onlineUrl: text("online_url"),
    capacity: integer("capacity"),
    registrationOpen: boolean("registration_open").notNull().default(true),
    registrationDeadline: timestamp("registration_deadline", { withTimezone: true }),
    waitlistEnabled: boolean("waitlist_enabled").notNull().default(true),
    /** Public registrations hold a place only after the emailed link is confirmed. */
    requireConfirmation: boolean("require_confirmation").notNull().default(true),
    /** Listed on the public events page (published events only). */
    isListed: boolean("is_listed").notNull().default(true),
    coverImageUrl: text("cover_image_url"),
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
    uniqueIndex("idx_events_slug_active")
      .on(table.slug)
      .where(sql`${table.deletedAt} is null`),
    index("idx_events_start")
      .on(table.startAt)
      .where(sql`${table.deletedAt} is null`),
    index("idx_events_search").using("gin", sql`${table.searchText} gin_trgm_ops`),
    index("idx_events_owner").on(table.ownerId),
    index("idx_events_team").on(table.teamId),
    index("idx_events_tags").using("gin", table.tags),
    index("idx_events_custom").using("gin", table.customFields),
  ],
);

export const eventSessions = pgTable(
  "event_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }),
    location: text("location"),
    speakers: text("speakers"),
    displayOrder: integer("display_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_event_sessions_event").on(table.eventId, table.startAt)],
);

export type RegistrationFieldOption = { value: string; label: string };

/** Extra questions on the public registration form. */
export const eventRegistrationFields = pgTable(
  "event_registration_fields",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: text("type", {
      enum: ["text", "textarea", "select", "multi_select", "checkbox", "number", "phone"],
    }).notNull(),
    options: jsonb("options").$type<RegistrationFieldOption[]>().notNull().default([]),
    isRequired: boolean("is_required").notNull().default(false),
    displayOrder: integer("display_order").notNull().default(0),
  },
  (table) => [uniqueIndex("idx_event_registration_fields_key").on(table.eventId, table.key)],
);

export const REGISTRATION_STATUSES = [
  "pending",
  "registered",
  "waitlisted",
  "cancelled",
  "attended",
  "no_show",
] as const;

/**
 * A contact's registration for an event. `pending` holds no place until the
 * registrant confirms the emailed link.
 */
export const eventRegistrations = pgTable(
  "event_registrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    status: text("status", { enum: REGISTRATION_STATUSES }).notNull().default("registered"),
    /** Answer to an invitation. */
    rsvp: text("rsvp", { enum: ["accepted", "declined", "maybe"] }),
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
    source: text("source", { enum: ["public", "staff", "invitation", "import", "api"] })
      .notNull()
      .default("staff"),
    sourceSegmentId: uuid("source_segment_id").references(() => segments.id, { onDelete: "set null" }),
    locale: text("locale").notNull().default("en"),
    /** Whether a public registration matched an existing contact by email (not proven). */
    unverifiedMatch: boolean("unverified_match").notNull().default(false),
    confirmationTokenHash: text("confirmation_token_hash"),
    confirmationExpiresAt: timestamp("confirmation_expires_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    /** Lets the registrant view or cancel the registration from emails. */
    manageTokenHash: text("manage_token_hash"),
    invitedAt: timestamp("invited_at", { withTimezone: true }),
    /** When the registration joined the waitlist: its position (oldest first). */
    waitlistedAt: timestamp("waitlisted_at", { withTimezone: true }),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_event_registrations_unique").on(table.eventId, table.contactId),
    index("idx_event_registrations_status").on(table.eventId, table.status, table.registeredAt),
    index("idx_event_registrations_contact").on(table.contactId),
    uniqueIndex("idx_event_registrations_confirmation")
      .on(table.confirmationTokenHash)
      .where(sql`${table.confirmationTokenHash} is not null`),
    uniqueIndex("idx_event_registrations_manage")
      .on(table.manageTokenHash)
      .where(sql`${table.manageTokenHash} is not null`),
  ],
);

/** Planned invitations, reminders and follow-ups. Processing one creates a mailing. */
export const eventEmailSchedules = pgTable(
  "event_email_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["invitation", "reminder", "followup"] }).notNull(),
    /** Who receives it: registration statuses, or a segment for invitations. */
    audience: jsonb("audience").$type<{ statuses?: string[]; segmentId?: string }>().notNull().default({}),
    segmentId: uuid("segment_id").references(() => segments.id, { onDelete: "set null" }),
    templateId: uuid("template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
    subject: text("subject").notNull(),
    bodyHtml: text("body_html").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    status: text("status", { enum: ["pending", "processing", "prepared", "cancelled", "failed"] })
      .notNull()
      .default("pending"),
    mailingId: uuid("mailing_id").references(() => mailings.id, { onDelete: "set null" }),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** Set instead of `createdBy` when an API key created the schedule; it runs with the key's access. */
    createdByApiKeyId: uuid("created_by_api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [
    index("idx_event_email_schedules_event").on(table.eventId),
    index("idx_event_email_schedules_due").on(table.status, table.scheduledAt),
  ],
);

/**
 * One "invite a segment" run: a background job registers the segment's
 * contacts as invited (see modules/events/invitations.ts), then releases the
 * invitation email schedule, if any.
 */
export const eventInvitations = pgTable(
  "event_invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    segmentId: uuid("segment_id").references(() => segments.id, { onDelete: "set null" }),
    /** The invitation email, sent once every contact is registered. */
    scheduleId: uuid("schedule_id").references(() => eventEmailSchedules.id, { onDelete: "set null" }),
    status: text("status", { enum: ["pending", "running", "done", "failed", "cancelled"] })
      .notNull()
      .default("pending"),
    /** Contacts of the segment the creator can read, counted when the run starts. */
    total: integer("total").notNull().default(0),
    invitedCount: integer("invited_count").notNull().default(0),
    /** Contacts that already had a registration. */
    skippedCount: integer("skipped_count").notNull().default(0),
    /** Keyset cursor: the last contact id processed, so a retried job resumes. */
    lastContactId: uuid("last_contact_id"),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByApiKeyId: uuid("created_by_api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [index("idx_event_invitations_event").on(table.eventId, table.createdAt)],
);
