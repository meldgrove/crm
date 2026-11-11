import { z } from "zod";
import { ACCESS_LEVELS } from "../roles";
import { refSchema } from "./records";

/** Longest authored body (HTML) of a template or message. */
export const EMAIL_BODY_MAX_LENGTH = 200_000;
/** Longest subject; RFC 5322 limits a header line to 998 characters. */
export const EMAIL_SUBJECT_MAX_LENGTH = 500;

/**
 * A reusable subject and body. Templates follow the sharing rule: the owner,
 * their team and grantees can read; the owner and people with manage access
 * edit. Bodies are sanitized rich text with merge fields.
 */
export const emailTemplateSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    subject: z.string(),
    bodyHtml: z.string(),
    category: z.string().nullable(),
    owner: refSchema.nullable(),
    team: refSchema.nullable(),
    access: z.enum(ACCESS_LEVELS),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "EmailTemplate" });
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export const emailTemplateCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    subject: z.string().trim().max(EMAIL_SUBJECT_MAX_LENGTH),
    bodyHtml: z.string().max(EMAIL_BODY_MAX_LENGTH),
    category: z.string().trim().max(100).nullable().optional(),
    teamId: z.uuid().nullable().optional(),
  })
  .meta({ id: "EmailTemplateCreate" });
export type EmailTemplateCreate = z.infer<typeof emailTemplateCreateSchema>;

export const emailTemplatePatchSchema = emailTemplateCreateSchema
  .partial()
  .meta({ id: "EmailTemplatePatch" });
export type EmailTemplatePatch = z.infer<typeof emailTemplatePatchSchema>;

export const emailTemplateListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  category: z.string().trim().max(100).optional(),
});
export type EmailTemplateListQuery = z.infer<typeof emailTemplateListQuerySchema>;

export const emailTemplateCategoriesSchema = z.object({ categories: z.array(z.string()) });

/** Renders a subject and body with merge fields, for a contact or with example values. */
export const emailPreviewInputSchema = z
  .object({
    subject: z.string().max(EMAIL_SUBJECT_MAX_LENGTH),
    bodyHtml: z.string().max(EMAIL_BODY_MAX_LENGTH),
    contactId: z.uuid().nullable().optional(),
    /** Append the organization's email signature, as one-to-one email does. */
    includeSignature: z.boolean().optional(),
  })
  .meta({ id: "EmailPreviewInput" });
export type EmailPreviewInput = z.infer<typeof emailPreviewInputSchema>;

export const emailPreviewSchema = z
  .object({
    subject: z.string(),
    html: z.string(),
    text: z.string(),
    /** Placeholders that are not merge fields; sending refuses them. */
    unknownFields: z.array(z.string()),
    /** True when example values were used (no contact chosen). */
    sample: z.boolean(),
  })
  .meta({ id: "EmailPreview" });
export type EmailPreview = z.infer<typeof emailPreviewSchema>;
