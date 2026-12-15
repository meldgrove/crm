import { z } from "zod";
import { calendarDaySchema } from "../dates";
import { recordMetaSchema, refSchema } from "./records";

const optionalText = (max = 500) => z.string().trim().max(max).nullable().optional();

/**
 * A reference to an organization from another one (the parent). `deleted`
 * marks a deleted parent: the link stays so restoring it brings the
 * hierarchy back.
 */
export const organizationRefSchema = refSchema
  .extend({ deleted: z.boolean() })
  .meta({ id: "OrganizationRef" });
export type OrganizationRef = z.infer<typeof organizationRefSchema>;

export const organizationSchema = recordMetaSchema
  .extend({
    name: z.string(),
    legalName: z.string().nullable(),
    type: z.string().nullable(),
    industry: z.string().nullable(),
    size: z.string().nullable(),
    website: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    addressStreet: z.string().nullable(),
    addressPostalCode: z.string().nullable(),
    addressCity: z.string().nullable(),
    addressRegion: z.string().nullable(),
    addressCountry: z.string().nullable(),
    logoUrl: z.string().nullable(),
    description: z.string().nullable(),
    /** The parent organization; null when there is none or the principal can't read it. */
    parent: organizationRefSchema.nullable(),
    /** Set on deleted organizations (only administrators can read them). */
    deletedAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: "Organization" });
export type Organization = z.infer<typeof organizationSchema>;

const organizationFields = {
  legalName: optionalText(300),
  type: optionalText(200),
  industry: optionalText(200),
  size: optionalText(100),
  website: optionalText(2000),
  email: z.email().max(320).nullable().optional(),
  phone: optionalText(100),
  addressStreet: optionalText(),
  addressPostalCode: optionalText(40),
  addressCity: optionalText(200),
  addressRegion: optionalText(200),
  addressCountry: optionalText(200),
  logoUrl: optionalText(2000),
  description: optionalText(20_000),
  /** Another organization the principal can read; changes that would create a cycle answer 409. */
  parentId: z.uuid().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  ownerId: z.uuid().nullable().optional(),
  teamId: z.uuid().nullable().optional(),
};

export const organizationCreateSchema = z
  .object({ name: z.string().trim().min(1).max(300), ...organizationFields })
  .meta({ id: "OrganizationCreate" });
export type OrganizationCreate = z.infer<typeof organizationCreateSchema>;

/** Partial update. Send `version` to detect concurrent edits (409 on mismatch). */
export const organizationPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(300).optional(),
    ...organizationFields,
    version: z.number().int().optional(),
  })
  .meta({ id: "OrganizationPatch" });
export type OrganizationPatch = z.infer<typeof organizationPatchSchema>;

// ── Linked contacts ─────────────────────────────────────────────────────

/** A contact linked to the organization (the same link a contact lists under `organizations`). */
export const organizationContactSchema = z
  .object({
    linkId: z.uuid(),
    contact: refSchema,
    email: z.string().nullable(),
    jobTitle: z.string().nullable(),
    role: z.string().nullable(),
    /** This is the contact's primary organization. */
    isPrimary: z.boolean(),
    startDate: z.string().nullable(),
    endDate: z.string().nullable(),
  })
  .meta({ id: "OrganizationContact" });
export type OrganizationContact = z.infer<typeof organizationContactSchema>;

export const organizationContactListSchema = z.object({
  items: z.array(organizationContactSchema),
  /** Linked contacts the principal can read (the list may be a page of them). */
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type OrganizationContactList = z.infer<typeof organizationContactListSchema>;

export const organizationContactListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});

export const organizationContactInputSchema = z
  .object({
    contactId: z.uuid(),
    role: optionalText(200),
    /** Make this the contact's primary organization. Default: only when the contact has no other link. */
    isPrimary: z.boolean().optional(),
    startDate: calendarDaySchema.nullable().optional(),
    endDate: calendarDaySchema.nullable().optional(),
  })
  .meta({ id: "OrganizationContactInput" });
export type OrganizationContactInput = z.infer<typeof organizationContactInputSchema>;

export const organizationContactPatchSchema = organizationContactInputSchema
  .omit({ contactId: true })
  .partial()
  .meta({ id: "OrganizationContactPatch" });
export type OrganizationContactPatch = z.infer<typeof organizationContactPatchSchema>;

// ── Hierarchy ───────────────────────────────────────────────────────────

export const organizationSummarySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    type: z.string().nullable(),
    website: z.string().nullable(),
    addressCity: z.string().nullable(),
  })
  .meta({ id: "OrganizationSummary" });
export type OrganizationSummary = z.infer<typeof organizationSummarySchema>;

/** Child organizations the principal can read, by name. */
export const organizationChildrenSchema = z.object({
  items: z.array(organizationSummarySchema),
  total: z.number().int(),
});
export type OrganizationChildren = z.infer<typeof organizationChildrenSchema>;

// ── Possible duplicates ─────────────────────────────────────────────────

export const SIMILAR_REASONS = ["similar_name", "same_domain"] as const;
export type SimilarReason = (typeof SIMILAR_REASONS)[number];

export const similarOrganizationsQuerySchema = z.object({
  name: z.string().trim().max(300).optional(),
  /** A website; its domain is compared with the websites and email domains of organizations. */
  website: z.string().trim().max(2000).optional(),
  /** An email address; its domain is compared like the website's. */
  email: z.string().trim().max(320).optional(),
  /** Leave out this organization (when editing it). */
  excludeId: z.uuid().optional(),
});
export type SimilarOrganizationsQuery = z.infer<typeof similarOrganizationsQuerySchema>;

export const similarOrganizationSchema = organizationSummarySchema
  .extend({ reasons: z.array(z.enum(SIMILAR_REASONS)).min(1) })
  .meta({ id: "SimilarOrganization" });
export type SimilarOrganization = z.infer<typeof similarOrganizationSchema>;

export const similarOrganizationsSchema = z.object({ items: z.array(similarOrganizationSchema) });

export const organizationPairSchema = z.object({ sourceId: z.uuid(), targetId: z.uuid() });
export type OrganizationPair = z.infer<typeof organizationPairSchema>;

export const organizationDuplicatesSchema = z.object({
  items: z.array(
    z.object({
      first: refSchema,
      second: refSchema,
      reason: z.enum(SIMILAR_REASONS),
    }),
  ),
});
export type OrganizationDuplicates = z.infer<typeof organizationDuplicatesSchema>;

export const organizationPreviewSchema = z.object({
  source: organizationSchema,
  target: organizationSchema,
  contacts: z.number(),
  children: z.number(),
  deals: z.number(),
  activities: z.number(),
  revision: z.string(),
});
export type OrganizationPreview = z.infer<typeof organizationPreviewSchema>;
export const organizationMergeSchema = organizationPairSchema.extend({
  revision: z.string().length(64),
  takeFromSource: z.array(z.string().max(200)).max(500),
});
export type OrganizationMerge = z.infer<typeof organizationMergeSchema>;
