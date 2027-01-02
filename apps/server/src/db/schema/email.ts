import {
  bigint,
  boolean,
  customType,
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
import type { FilterState } from "@crm/shared/filters";
import { users } from "./auth";
import { teams } from "./identity";
import { contacts } from "./contacts";
import { timestamps, newestFirst } from "./columns";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * A mailbox the CRM sends from (SMTP) and optionally reads logged mail from
 * (IMAP). Passwords are encrypted with ENCRYPTION_KEY (src/core/crypto.ts).
 * A team account is used for that team's mail; the default account otherwise.
 */
export const emailAccounts = pgTable(
  "email_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "cascade" }),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    fromName: text("from_name").notNull(),
    fromEmail: text("from_email").notNull(),
    replyTo: text("reply_to"),
    smtpHost: text("smtp_host").notNull(),
    smtpPort: integer("smtp_port").notNull().default(587),
    /** `tls` (implicit TLS, usually 465), `starttls` (usually 587) or `none` (development only). */
    smtpSecurity: text("smtp_security", { enum: ["tls", "starttls", "none"] })
      .notNull()
      .default("starttls"),
    smtpUser: text("smtp_user"),
    smtpPasswordEncrypted: text("smtp_password_encrypted"),
    /** Upper bound of messages per minute through this account. */
    sendRatePerMinute: integer("send_rate_per_minute").notNull().default(120),
    imapEnabled: boolean("imap_enabled").notNull().default(false),
    imapHost: text("imap_host"),
    imapPort: integer("imap_port").default(993),
    imapSecurity: text("imap_security", { enum: ["tls", "starttls", "none"] }).default("tls"),
    imapUser: text("imap_user"),
    imapPasswordEncrypted: text("imap_password_encrypted"),
    imapMailbox: text("imap_mailbox").default("INBOX"),
    /**
     * `authserv-id` of the mail server that receives the logging mailbox's mail.
     * Its Authentication-Results header (the topmost one) counts as sender
     * authentication when the message carries no aligned DKIM signature.
     */
    trustedAuthservId: text("trusted_authserv_id"),
    /** IMAP polling state: UIDVALIDITY of the mailbox and the last UID stored. */
    imapUidValidity: text("imap_uid_validity"),
    imapLastUid: bigint("imap_last_uid", { mode: "number" }),
    imapLastPolledAt: timestamp("imap_last_polled_at", { withTimezone: true }),
    /** Hash of the secret for the inbound webhook (raw MIME POST) and the delivery-event webhook. */
    inboundSecretHash: text("inbound_secret_hash"),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    lastInboundError: text("last_inbound_error"),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastTestError: text("last_test_error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("idx_email_accounts_default")
      .on(sql`coalesce(${table.teamId}, '00000000-0000-0000-0000-000000000000'::uuid)`)
      .where(sql`${table.isDefault}`),
  ],
);

export const emailTemplates = pgTable("email_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  bodyHtml: text("body_html").notNull(),
  category: text("category"),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
  ...timestamps(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const emailThreads = pgTable(
  "email_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: text("subject"),
    /** Subject without reply/forward prefixes, lowercase: threads messages without reply headers. */
    normalizedSubject: text("normalized_subject"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
    messageCount: integer("message_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_email_threads_last").on(newestFirst(table.lastMessageAt)),
    index("idx_email_threads_subject").on(table.normalizedSubject, newestFirst(table.lastMessageAt)),
  ],
);

export type EmailAddress = { email: string; name?: string | null };

/** One email message: sent from the CRM, or logged from a mailbox. */
export const emails = pgTable(
  "emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    direction: text("direction", { enum: ["outbound", "inbound"] }).notNull(),
    /** `sent` from the CRM, `logged` from the logging mailbox. */
    origin: text("origin", { enum: ["sent", "logged", "mailing"] }).notNull(),
    /** Delivery events move `sent` on to `delivered`, `bounced` or `complained`. */
    status: text("status", {
      enum: ["queued", "sent", "failed", "unknown", "received", "delivered", "bounced", "complained"],
    }).notNull(),
    messageId: text("message_id"),
    inReplyTo: text("in_reply_to"),
    threadId: uuid("thread_id").references(() => emailThreads.id, { onDelete: "set null" }),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    to: jsonb("to").$type<EmailAddress[]>().notNull().default([]),
    cc: jsonb("cc").$type<EmailAddress[]>().notNull().default([]),
    subject: text("subject"),
    bodyText: text("body_text"),
    /** Sanitized HTML. */
    bodyHtml: text("body_html"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    accountId: uuid("account_id").references(() => emailAccounts.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    templateId: uuid("template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
    error: text("error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_emails_message_id")
      .on(table.messageId)
      .where(sql`${table.messageId} is not null`),
    index("idx_emails_thread").on(table.threadId, table.occurredAt),
    index("idx_emails_occurred").on(newestFirst(table.occurredAt), newestFirst(table.id)),
    index("idx_emails_user").on(table.userId, newestFirst(table.occurredAt)),
  ],
);

export const emailContacts = pgTable(
  "email_contacts",
  {
    emailId: uuid("email_id")
      .notNull()
      .references(() => emails.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["from", "to", "cc"] }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.emailId, table.contactId] }),
    index("idx_email_contacts_contact").on(table.contactId),
  ],
);

export type MailingAudience =
  | { kind: "contacts"; contactIds: string[] }
  | { kind: "segment"; segmentId: string }
  | { kind: "filter"; filters: FilterState };

/** A bulk email to many contacts. */
export const mailings = pgTable(
  "mailings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    bodyHtml: text("body_html").notNull(),
    templateId: uuid("template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
    accountId: uuid("account_id").references(() => emailAccounts.id, { onDelete: "set null" }),
    /**
     * Set when the mailing starts: a person chose its account (true), or the
     * default applied (false). With true and no account, the account was deleted.
     */
    accountChosen: boolean("account_chosen"),
    audience: jsonb("audience").$type<MailingAudience>(),
    status: text("status", { enum: ["draft", "scheduled", "sending", "sent", "failed", "cancelled"] })
      .notNull()
      .default("draft"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    /** A due mailing that had to wait (`lastError` says why) is tried again at this time. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    trackOpens: boolean("track_opens").notNull().default(false),
    trackClicks: boolean("track_clicks").notNull().default(false),
    recipientCount: integer("recipient_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    suppressedCount: integer("suppressed_count").notNull().default(0),
    bouncedCount: integer("bounced_count").notNull().default(0),
    openedCount: integer("opened_count").notNull().default(0),
    clickedCount: integer("clicked_count").notNull().default(0),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    /**
     * Who sent or scheduled the mailing (a user or an API key). A scheduled
     * mailing starts with this principal's access when it is due.
     */
    sentByKind: text("sent_by_kind", { enum: ["user", "api_key", "system"] }),
    sentById: uuid("sent_by_id"),
    sentByLabel: text("sent_by_label"),
    /** Why the mailing failed to start, stopped, or is due and still waits. */
    lastError: text("last_error"),
    ...timestamps(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_mailings_status").on(table.status, table.scheduledAt),
    index("idx_mailings_created").on(newestFirst(table.createdAt)),
  ],
);

/**
 * One recipient of a mailing, snapshotted when the mailing starts. A recipient
 * left in `sending` by a crash becomes `unknown` and is never sent again
 * automatically, so nobody gets the same mail twice. Cancelling a sending
 * mailing moves its pending recipients to `cancelled`.
 */
export const mailingRecipients = pgTable(
  "mailing_recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mailingId: uuid("mailing_id")
      .notNull()
      .references(() => mailings.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    /** Merge field values at the time the mailing started. */
    mergeData: jsonb("merge_data").$type<Record<string, string>>().notNull().default({}),
    status: text("status", {
      enum: ["pending", "sending", "sent", "failed", "suppressed", "bounced", "unknown", "cancelled"],
    })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    emailId: uuid("email_id").references(() => emails.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_mailing_recipients_address").on(table.mailingId, sql`lower(${table.email})`),
    index("idx_mailing_recipients_status").on(table.mailingId, table.status),
    index("idx_mailing_recipients_contact").on(table.contactId),
  ],
);

/**
 * Addresses that must not receive bulk email. Keyed by a hash of the
 * lowercase address so a deleted contact's opt-out survives.
 */
export const emailSuppressions = pgTable("email_suppressions", {
  addressHash: text("address_hash").primaryKey(),
  /** The address, for administrators; removed when its contact is erased. */
  email: text("email"),
  reason: text("reason", { enum: ["unsubscribed", "bounced", "complained", "manual"] }).notNull(),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Transactional messages (confirmations, invitations, password links) waiting for the worker. */
export const outboundMessages = pgTable(
  "outbound_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    toEmail: text("to_email").notNull(),
    toName: text("to_name"),
    /** Further To recipients and Cc recipients (one-to-one email to several people). */
    toMore: jsonb("to_more").$type<EmailAddress[]>().notNull().default([]),
    cc: jsonb("cc").$type<EmailAddress[]>().notNull().default([]),
    /** Overrides the account's From name, e.g. the person who wrote the message. */
    fromName: text("from_name"),
    replyTo: text("reply_to"),
    /** The Message-ID header, fixed before the first attempt so retries keep it. */
    messageId: text("message_id"),
    inReplyTo: text("in_reply_to"),
    subject: text("subject").notNull(),
    bodyHtml: text("body_html").notNull(),
    bodyText: text("body_text").notNull(),
    /** e.g. an iCalendar attachment: [{ filename, contentType, content(base64) }] */
    attachments: jsonb("attachments")
      .$type<{ filename: string; contentType: string; content: string }[]>()
      .notNull()
      .default([]),
    headers: jsonb("headers").$type<Record<string, string>>().notNull().default({}),
    accountId: uuid("account_id").references(() => emailAccounts.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** Log the sent message on this contact's timeline. */
    logToTimeline: boolean("log_to_timeline").notNull().default(false),
    /** Contacts the logged email links to (besides `contactId`), with their role. */
    contactLinks: jsonb("contact_links")
      .$type<{ contactId: string; role: "to" | "cc" }[]>()
      .notNull()
      .default([]),
    /** The person who wrote the message; the logged email belongs to them. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    templateId: uuid("template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
    /** Only pending messages may be sent. An interrupted or unconfirmed send becomes unknown. */
    status: text("status", { enum: ["pending", "sending", "sent", "failed", "unknown"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    emailId: uuid("email_id").references(() => emails.id, { onDelete: "set null" }),
    /** While sending, the start of this attempt. Once sent, the confirmation time. Otherwise null. */
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_outbound_messages_status").on(table.status, table.createdAt)],
);

/** Raw messages received for logging, kept until processed. */
export const inboundMessages = pgTable(
  "inbound_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").references(() => emailAccounts.id, { onDelete: "set null" }),
    source: text("source", { enum: ["imap", "webhook"] }).notNull(),
    /** Hash of the Message-ID, or of the raw message for IMAP mail with no usable ID. */
    messageIdHash: text("message_id_hash"),
    raw: bytea("raw"),
    sizeBytes: integer("size_bytes").notNull().default(0),
    status: text("status", { enum: ["pending", "processed", "ignored", "failed"] })
      .notNull()
      .default("pending"),
    /** Why a message was ignored or failed, e.g. `sender_not_authenticated`. */
    reason: text("reason"),
    emailId: uuid("email_id").references(() => emails.id, { onDelete: "set null" }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("idx_inbound_messages_message")
      .on(table.accountId, table.messageIdHash)
      .where(sql`${table.messageIdHash} is not null`),
    index("idx_inbound_messages_status").on(table.status, table.receivedAt),
  ],
);
