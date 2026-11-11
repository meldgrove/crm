import { z } from "zod";
import { ACCESS_LEVELS } from "../roles";
import { filterStateSchema } from "../filters";
import { refSchema } from "./records";
import { EMAIL_BODY_MAX_LENGTH, EMAIL_SUBJECT_MAX_LENGTH, emailPreviewSchema } from "./email-templates";

/**
 * Mailings: one subject and body sent to many contacts. A mailing starts as a
 * draft (members), is sent now or scheduled (managers), and is delivered in
 * the background with per-recipient status. Mailings follow the sharing rule
 * (shareable type `mailing`).
 */
export const MAILING_STATUSES = ["draft", "scheduled", "sending", "sent", "failed", "cancelled"] as const;
export type MailingStatus = (typeof MAILING_STATUSES)[number];

/**
 * - `pending`: waiting to be sent; `sending`: being sent right now.
 * - `sent`: accepted by the mail server; `bounced`: reported back as undeliverable.
 * - `failed`: refused or gave up after retries (can be retried).
 * - `suppressed`: the address unsubscribed, bounced or complained; never sent.
 * - `unknown`: sending was interrupted, so it is unclear whether the message
 *   went out; it is never sent again automatically.
 * - `cancelled`: the mailing was cancelled before this recipient's turn.
 */
export const MAILING_RECIPIENT_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
  "suppressed",
  "bounced",
  "unknown",
  "cancelled",
] as const;
export type MailingRecipientStatus = (typeof MAILING_RECIPIENT_STATUSES)[number];

/** Registration statuses an event audience can choose (the events module's statuses). */
export const MAILING_EVENT_STATUSES = [
  "pending",
  "registered",
  "waitlisted",
  "cancelled",
  "attended",
  "no_show",
] as const;
export type MailingEventStatus = (typeof MAILING_EVENT_STATUSES)[number];

/** Most contacts a mailing can name directly (audience kind `contacts`). */
export const MAILING_CONTACTS_MAX = 10_000;

/**
 * Who receives a mailing: chosen contacts, a segment, a filter over contacts,
 * or the registrants of an event with the given statuses. Only contacts the
 * person sending can read, with a primary email address, receive it; each
 * address once.
 */
export const mailingAudienceSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("contacts"), contactIds: z.array(z.uuid()).max(MAILING_CONTACTS_MAX) }),
    z.object({ kind: z.literal("segment"), segmentId: z.uuid() }),
    z.object({ kind: z.literal("filter"), filters: filterStateSchema }),
    z.object({
      kind: z.literal("event"),
      eventId: z.uuid(),
      statuses: z.array(z.enum(MAILING_EVENT_STATUSES)).min(1).max(MAILING_EVENT_STATUSES.length),
    }),
  ])
  .meta({ id: "MailingAudience" });
export type MailingAudienceInput = z.infer<typeof mailingAudienceSchema>;
export type MailingAudienceKind = MailingAudienceInput["kind"];

/** Recipient numbers of a mailing, by status, plus unique opens and clicks. */
export const mailingCountsSchema = z
  .object({
    recipients: z.number().int(),
    pending: z.number().int(),
    sending: z.number().int(),
    sent: z.number().int(),
    failed: z.number().int(),
    suppressed: z.number().int(),
    bounced: z.number().int(),
    unknown: z.number().int(),
    cancelled: z.number().int(),
    opened: z.number().int(),
    clicked: z.number().int(),
  })
  .meta({ id: "MailingCounts" });
export type MailingCounts = z.infer<typeof mailingCountsSchema>;

export const mailingSummarySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    subject: z.string(),
    status: z.enum(MAILING_STATUSES),
    audience: mailingAudienceSchema.nullable(),
    /** The segment's or event's name, when the audience names one you can read. */
    audienceLabel: z.string().nullable(),
    template: refSchema.nullable(),
    /** The sending account (label: name and address); null: the default account. */
    account: refSchema.nullable(),
    trackOpens: z.boolean(),
    trackClicks: z.boolean(),
    scheduledAt: z.iso.datetime().nullable(),
    startedAt: z.iso.datetime().nullable(),
    completedAt: z.iso.datetime().nullable(),
    counts: mailingCountsSchema,
    /** Why a mailing failed to start or was stopped. */
    lastError: z.string().nullable(),
    /** The event whose email schedule created the mailing. */
    event: refSchema.nullable(),
    owner: refSchema.nullable(),
    team: refSchema.nullable(),
    /** Who sent or scheduled it. */
    sentBy: refSchema.nullable(),
    access: z.enum(ACCESS_LEVELS),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "MailingSummary" });
export type MailingSummary = z.infer<typeof mailingSummarySchema>;

export const mailingSchema = mailingSummarySchema.extend({ bodyHtml: z.string() }).meta({ id: "Mailing" });
export type Mailing = z.infer<typeof mailingSchema>;

export const mailingCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    subject: z.string().trim().max(EMAIL_SUBJECT_MAX_LENGTH).optional(),
    bodyHtml: z.string().max(EMAIL_BODY_MAX_LENGTH).optional(),
    templateId: z.uuid().nullable().optional(),
    accountId: z.uuid().nullable().optional(),
    audience: mailingAudienceSchema.nullable().optional(),
    trackOpens: z.boolean().optional(),
    trackClicks: z.boolean().optional(),
    teamId: z.uuid().nullable().optional(),
  })
  .meta({ id: "MailingCreate" });
export type MailingCreate = z.infer<typeof mailingCreateSchema>;

/** Only drafts change content; the name and team can change at any time. */
export const mailingPatchSchema = mailingCreateSchema.partial().meta({ id: "MailingPatch" });
export type MailingPatch = z.infer<typeof mailingPatchSchema>;

export const mailingListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  status: z.enum(MAILING_STATUSES).optional(),
});
export type MailingListQuery = z.infer<typeof mailingListQuerySchema>;

/** Previews another audience than the saved one (the editor's live counts). */
export const mailingAudiencePreviewInputSchema = z
  .object({ audience: mailingAudienceSchema.nullable().optional() })
  .meta({ id: "MailingAudiencePreviewInput" });
export type MailingAudiencePreviewInput = z.infer<typeof mailingAudiencePreviewInputSchema>;

export const mailingAudiencePreviewSchema = z
  .object({
    /** Addresses that will receive the mailing. */
    recipients: z.number().int(),
    /** Addresses skipped because they unsubscribed, bounced or complained. */
    suppressed: z.number().int(),
    /** Contacts without a primary email address. */
    withoutEmail: z.number().int(),
    /** Contacts in the audience that you can't read (they are left out). */
    unreadable: z.number().int(),
    /** Contacts that share an address with another recipient (the address gets one message). */
    duplicates: z.number().int(),
    /** The first recipients (at most 10), suppressed ones marked. */
    sample: z.array(
      z.object({
        contactId: z.uuid(),
        name: z.string(),
        email: z.string(),
        suppressed: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: "MailingAudiencePreview" });
export type MailingAudiencePreview = z.infer<typeof mailingAudiencePreviewSchema>;

export const mailingPreviewInputSchema = z
  .object({
    subject: z.string().max(EMAIL_SUBJECT_MAX_LENGTH),
    bodyHtml: z.string().max(EMAIL_BODY_MAX_LENGTH),
    /** Render for this contact (you need read access); default: example values. */
    contactId: z.uuid().nullable().optional(),
  })
  .meta({ id: "MailingPreviewInput" });
export type MailingPreviewInput = z.infer<typeof mailingPreviewInputSchema>;

/** The rendered message: like an email preview, with the unsubscribe footer a mailing gets. */
export const mailingPreviewSchema = emailPreviewSchema;
export type MailingPreview = z.infer<typeof mailingPreviewSchema>;

export const mailingTestInputSchema = z
  .object({
    /** Fill in merge fields for this contact (read access); default: example values. */
    contactId: z.uuid().nullable().optional(),
  })
  .meta({ id: "MailingTestInput" });
export type MailingTestInput = z.infer<typeof mailingTestInputSchema>;

export const mailingTestResultSchema = z
  .object({ ok: z.literal(true), to: z.string() })
  .meta({ id: "MailingTestResult" });
export type MailingTestResult = z.infer<typeof mailingTestResultSchema>;

export const mailingSendInputSchema = z
  .object({
    /** Send later (at least a minute ahead); omit or null to send now. */
    scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .meta({ id: "MailingSendInput" });
export type MailingSendInput = z.infer<typeof mailingSendInputSchema>;

export const mailingRetryResultSchema = z
  .object({ requeued: z.number().int() })
  .meta({ id: "MailingRetryResult" });
export type MailingRetryResult = z.infer<typeof mailingRetryResultSchema>;

export const mailingRecipientSchema = z
  .object({
    id: z.uuid(),
    /** The contact, while it exists. */
    contactId: z.uuid().nullable(),
    name: z.string(),
    email: z.string(),
    status: z.enum(MAILING_RECIPIENT_STATUSES),
    attempts: z.number().int(),
    lastError: z.string().nullable(),
    /** The logged message, once sent. */
    emailId: z.uuid().nullable(),
    sentAt: z.iso.datetime().nullable(),
    openedAt: z.iso.datetime().nullable(),
    clickedAt: z.iso.datetime().nullable(),
    bouncedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: "MailingRecipient" });
export type MailingRecipient = z.infer<typeof mailingRecipientSchema>;

export const mailingRecipientsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  status: z.enum(MAILING_RECIPIENT_STATUSES).optional(),
});
export type MailingRecipientsQuery = z.infer<typeof mailingRecipientsQuerySchema>;
