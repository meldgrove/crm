import { z } from "zod";
import { refSchema } from "./records";
import { EMAIL_BODY_MAX_LENGTH, EMAIL_SUBJECT_MAX_LENGTH } from "./email-templates";

/**
 * The email log (messages sent from the CRM and mail logged from a mailbox),
 * one-to-one sending, suppressions and the delivery-event webhook.
 * Accounts: ./email-accounts. Templates and previews: ./email-templates.
 * Merge fields: ./email-merge.
 */
export const EMAIL_DIRECTIONS = ["outbound", "inbound"] as const;
export type EmailDirection = (typeof EMAIL_DIRECTIONS)[number];
export const EMAIL_ORIGINS = ["sent", "logged", "mailing"] as const;
export const EMAIL_STATUSES = [
  "queued",
  "sent",
  "failed",
  "unknown",
  "received",
  "delivered",
  "bounced",
  "complained",
] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const emailAddressSchema = z.object({ email: z.string(), name: z.string().nullable().optional() });
export type EmailAddress = z.infer<typeof emailAddressSchema>;

export const emailSummarySchema = z
  .object({
    id: z.uuid(),
    direction: z.enum(EMAIL_DIRECTIONS),
    origin: z.enum(EMAIL_ORIGINS),
    status: z.enum(EMAIL_STATUSES),
    subject: z.string().nullable(),
    /** The start of the text body. */
    snippet: z.string(),
    from: emailAddressSchema,
    to: z.array(emailAddressSchema),
    cc: z.array(emailAddressSchema),
    occurredAt: z.iso.datetime(),
    /** The person who sent it, or who received it (logged mail). */
    user: refSchema.nullable(),
    /** Linked contacts the principal can read. */
    contacts: z.array(refSchema),
    threadId: z.uuid().nullable(),
  })
  .meta({ id: "EmailSummary" });
export type EmailSummary = z.infer<typeof emailSummarySchema>;

export const emailDetailSchema = emailSummarySchema
  .extend({
    /** Sanitized HTML; remote images are removed unless `remoteImages=true`. */
    bodyHtml: z.string().nullable(),
    bodyText: z.string().nullable(),
    hasRemoteImages: z.boolean(),
    remoteImagesBlocked: z.boolean(),
    messageId: z.string().nullable(),
    error: z.string().nullable(),
    deliveredAt: z.iso.datetime().nullable(),
    openedAt: z.iso.datetime().nullable(),
    clickedAt: z.iso.datetime().nullable(),
    bouncedAt: z.iso.datetime().nullable(),
    /** Every message of the thread the principal can see, oldest first (this one included). */
    thread: z.array(emailSummarySchema),
  })
  .meta({ id: "EmailDetail" });
export type EmailDetail = z.infer<typeof emailDetailSchema>;

export const emailListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  direction: z.enum(EMAIL_DIRECTIONS).optional(),
  contactId: z.uuid().optional(),
});
export type EmailListQuery = z.infer<typeof emailListQuerySchema>;

export const emailDetailQuerySchema = z.object({
  remoteImages: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
});

/** A recipient: a contact (its primary address) or an address. */
export const emailRecipientSchema = z.union([
  z.object({ contactId: z.uuid() }).strict(),
  z.object({ email: z.email().max(320), name: z.string().trim().max(200).nullable().optional() }).strict(),
]);
export type EmailRecipient = z.infer<typeof emailRecipientSchema>;

export const sendEmailSchema = z
  .object({
    to: z.array(emailRecipientSchema).min(1).max(50),
    cc: z.array(emailRecipientSchema).max(50).optional(),
    subject: z.string().trim().min(1).max(EMAIL_SUBJECT_MAX_LENGTH),
    bodyHtml: z.string().min(1).max(EMAIL_BODY_MAX_LENGTH),
    /** The template the message started from (recorded with the email). */
    templateId: z.uuid().nullable().optional(),
    /** Default: the default account of the sender's team, else the organization's. */
    accountId: z.uuid().nullable().optional(),
    /** Answer to a logged email: sets In-Reply-To and keeps the thread. */
    inReplyToEmailId: z.uuid().nullable().optional(),
  })
  .meta({ id: "SendEmail" });
export type SendEmail = z.infer<typeof sendEmailSchema>;

export const SUPPRESSION_REASONS = ["unsubscribed", "bounced", "complained", "manual"] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export const resolvedRecipientSchema = z.object({
  email: z.string(),
  name: z.string().nullable(),
  contactId: z.uuid().nullable(),
  role: z.enum(["to", "cc"]),
  /** The address is suppressed: one-to-one mail still goes out, mailings skip it. */
  suppressed: z.enum(SUPPRESSION_REASONS).nullable(),
});

export const sendEmailResultSchema = z
  .object({
    /** The queued message; the email log entry appears once it is sent. */
    id: z.uuid(),
    status: z.literal("queued"),
    recipients: z.array(resolvedRecipientSchema),
  })
  .meta({ id: "SendEmailResult" });
export type SendEmailResult = z.infer<typeof sendEmailResultSchema>;

/** Contacts with an address, for the recipient picker. */
export const recipientSuggestionSchema = z.object({
  contactId: z.uuid(),
  name: z.string(),
  email: z.string(),
  emailStatus: z.enum(["active", "unsubscribed", "bounced", "complained"]),
  suppressed: z.enum(SUPPRESSION_REASONS).nullable(),
});
export type RecipientSuggestion = z.infer<typeof recipientSuggestionSchema>;

export const recipientSearchQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  /** Look up these contacts (comma-separated ids) instead of searching. */
  ids: z.string().max(2000).optional(),
});

export const recipientSuggestionsSchema = z.object({
  items: z.array(recipientSuggestionSchema),
  /** When `q` is an email address: whether it is suppressed. */
  address: z.object({ email: z.string(), suppressed: z.enum(SUPPRESSION_REASONS).nullable() }).nullable(),
});
export type RecipientSuggestions = z.infer<typeof recipientSuggestionsSchema>;

export const suppressionSchema = z
  .object({
    addressHash: z.string(),
    /** Null when only the hash is known (unsubscribe of an address no contact has). */
    email: z.string().nullable(),
    reason: z.enum(SUPPRESSION_REASONS),
    source: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "Suppression" });
export type Suppression = z.infer<typeof suppressionSchema>;

export const suppressionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  reason: z.enum(SUPPRESSION_REASONS).optional(),
});
export type SuppressionListQuery = z.infer<typeof suppressionListQuerySchema>;

export const suppressionInputSchema = z
  .object({ email: z.email().max(320), reason: z.enum(SUPPRESSION_REASONS).optional() })
  .meta({ id: "SuppressionInput" });
export type SuppressionInput = z.infer<typeof suppressionInputSchema>;

export const addressHashParamSchema = z.object({ addressHash: z.string().regex(/^[0-9a-f]{64}$/) });

/**
 * Body of `POST /email-events/{accountId}`: delivery events from the mail
 * server or relay. A hard bounce or a complaint suppresses the address.
 */
export const DELIVERY_EVENT_TYPES = ["delivered", "bounce", "complaint", "open", "click"] as const;
export const deliveryEventSchema = z.object({
  type: z.enum(DELIVERY_EVENT_TYPES),
  email: z.email().max(320),
  /** Message-ID of the sent message, with or without angle brackets. */
  messageId: z.string().max(998).optional(),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  /** Bounces only; default `hard`. A soft bounce never suppresses. */
  bounceType: z.enum(["hard", "soft"]).optional(),
});
export type DeliveryEvent = z.infer<typeof deliveryEventSchema>;

export const deliveryEventsSchema = z
  .object({ events: z.array(deliveryEventSchema).min(1).max(500) })
  .meta({ id: "DeliveryEvents" });
export type DeliveryEvents = z.infer<typeof deliveryEventsSchema>;

export const deliveryEventsResultSchema = z.object({
  /** Events that matched a message or suppressed an address. */
  applied: z.number().int(),
  ignored: z.number().int(),
});

export const inboundAcceptedSchema = z.object({
  id: z.uuid().nullable(),
  /** The message was received before (same Message-ID); nothing new was stored. */
  duplicate: z.boolean(),
});
