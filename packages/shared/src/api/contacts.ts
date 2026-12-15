import { z } from "zod";
import { calendarDaySchema } from "../dates";
import { recordMetaSchema, refSchema } from "./records";

const optionalText = (max = 500) => z.string().trim().max(max).nullable().optional();
const emailSchema = z.email().max(320);

export const EMAIL_STATUSES = ["active", "unsubscribed", "bounced", "complained"] as const;

export const contactOrganizationSchema = z.object({
  linkId: z.uuid(),
  organization: refSchema,
  role: z.string().nullable(),
  isPrimary: z.boolean(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
});

export const contactSchema = recordMetaSchema
  .extend({
    name: z.string(),
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    salutation: z.string().nullable(),
    email: z.string().nullable(),
    additionalEmails: z.array(z.string()),
    phone: z.string().nullable(),
    mobile: z.string().nullable(),
    jobTitle: z.string().nullable(),
    addressStreet: z.string().nullable(),
    addressPostalCode: z.string().nullable(),
    addressCity: z.string().nullable(),
    addressRegion: z.string().nullable(),
    addressCountry: z.string().nullable(),
    website: z.string().nullable(),
    linkedinUrl: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    birthday: z.string().nullable(),
    notes: z.string().nullable(),
    source: z.string().nullable(),
    autoCreated: z.boolean(),
    emailStatus: z.enum(EMAIL_STATUSES),
    organizations: z.array(contactOrganizationSchema),
    /** Set on deleted contacts (only administrators can read them). */
    deletedAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: "Contact" });
export type Contact = z.infer<typeof contactSchema>;

const contactFields = {
  firstName: optionalText(200),
  lastName: optionalText(200),
  salutation: optionalText(100),
  email: emailSchema.nullable().optional(),
  additionalEmails: z.array(emailSchema).max(20).optional(),
  phone: optionalText(100),
  mobile: optionalText(100),
  jobTitle: optionalText(200),
  addressStreet: optionalText(),
  addressPostalCode: optionalText(40),
  addressCity: optionalText(200),
  addressRegion: optionalText(200),
  addressCountry: optionalText(200),
  website: optionalText(2000),
  linkedinUrl: optionalText(2000),
  avatarUrl: optionalText(2000),
  birthday: calendarDaySchema.nullable().optional(),
  notes: optionalText(20_000),
  source: optionalText(200),
  tags: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  ownerId: z.uuid().nullable().optional(),
  teamId: z.uuid().nullable().optional(),
};

export const contactCreateSchema = z
  .object({
    ...contactFields,
    organizations: z
      .array(
        z.object({ organizationId: z.uuid(), role: optionalText(200), isPrimary: z.boolean().optional() }),
      )
      .max(50)
      .optional(),
  })
  .meta({ id: "ContactCreate" });
export type ContactCreate = z.infer<typeof contactCreateSchema>;

/** Partial update. Send `version` to detect concurrent edits (409 on mismatch). */
export const contactPatchSchema = z
  .object({ ...contactFields, version: z.number().int().optional() })
  .meta({ id: "ContactPatch" });
export type ContactPatch = z.infer<typeof contactPatchSchema>;

export const contactOrganizationInputSchema = z.object({
  organizationId: z.uuid(),
  role: optionalText(200),
  isPrimary: z.boolean().optional(),
  startDate: calendarDaySchema.nullable().optional(),
  endDate: calendarDaySchema.nullable().optional(),
});

export const contactOrganizationPatchSchema = contactOrganizationInputSchema
  .omit({ organizationId: true })
  .partial();

export const duplicateCandidateSchema = z.object({
  contact: z.object({ id: z.uuid(), name: z.string(), email: z.string().nullable() }),
  duplicate: z.object({ id: z.uuid(), name: z.string(), email: z.string().nullable() }),
  reason: z.enum(["same_email", "similar_name"]),
});

/** Merges `sourceId` into `targetId`; fields picked from the source overwrite the target. */
export const contactMergeSchema = z.object({
  sourceId: z.uuid(),
  targetId: z.uuid(),
  /** Core field keys whose value should come from the source. */
  takeFromSource: z.array(z.string()).max(50).optional(),
});

export const duplicatesResponseSchema = z.object({ items: z.array(duplicateCandidateSchema) });
export type DuplicateCandidate = z.infer<typeof duplicateCandidateSchema>;
export type ContactMerge = z.infer<typeof contactMergeSchema>;
export type ContactOrganizationInput = z.infer<typeof contactOrganizationInputSchema>;
