import { z } from "zod";
import { ACCESS_LEVELS } from "../roles";
import { filterStateSchema } from "../filters";
import { refSchema } from "./records";

/**
 * Segments: named sets of contacts. A static segment holds explicit members;
 * a dynamic segment is a saved filter over contacts, evaluated live. Segments
 * follow the sharing rule (shareable type `segment`); members are always
 * limited to the contacts the principal can read.
 */
export const SEGMENT_TYPES = ["static", "dynamic"] as const;
export type SegmentType = (typeof SEGMENT_TYPES)[number];

/** Most contacts one request adds to or removes from a static segment. */
export const SEGMENT_MEMBER_BATCH_MAX = 1000;

export const segmentSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    type: z.enum(SEGMENT_TYPES),
    /** The saved filter of a dynamic segment; null for static ones. */
    filters: filterStateSchema.nullable(),
    /**
     * Active contacts in the segment that you can read. People who can read
     * every contact get the stored count, refreshed on every change and hourly.
     */
    memberCount: z.number().int(),
    /** When they were counted; null when the conditions can't be evaluated. */
    countedAt: z.iso.datetime().nullable(),
    owner: refSchema.nullable(),
    team: refSchema.nullable(),
    access: z.enum(ACCESS_LEVELS),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "Segment" });
export type Segment = z.infer<typeof segmentSchema>;

/** Memberships on a contact, without counting or disclosing the other members. */
export const contactSegmentsSchema = z
  .object({
    items: z.array(segmentSchema.pick({ id: true, name: true, type: true, access: true })),
    /** Some readable dynamic segments have unusable conditions. */
    incomplete: z.boolean(),
  })
  .meta({ id: "ContactSegments" });
export type ContactSegments = z.infer<typeof contactSegmentsSchema>;

export const segmentDetailSchema = segmentSchema
  .extend({
    /**
     * Why the saved filter can't be evaluated right now (a field was removed
     * or changed its type), or null. Members, previews and mailings refuse
     * such a segment until its filter is fixed.
     */
    filterProblem: z.string().nullable(),
  })
  .meta({ id: "SegmentDetail" });
export type SegmentDetail = z.infer<typeof segmentDetailSchema>;

export const segmentCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    type: z.enum(SEGMENT_TYPES),
    /** Required for dynamic segments. */
    filters: filterStateSchema.nullable().optional(),
    teamId: z.uuid().nullable().optional(),
    /** Static segments: first members (contacts you can read; others are skipped). */
    contactIds: z.array(z.uuid()).max(SEGMENT_MEMBER_BATCH_MAX).optional(),
  })
  .meta({ id: "SegmentCreate" });
export type SegmentCreate = z.infer<typeof segmentCreateSchema>;

/** The type can't change; copy a dynamic segment into a static one with `snapshot`. */
export const segmentPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    /** Dynamic segments only. */
    filters: filterStateSchema.optional(),
    teamId: z.uuid().nullable().optional(),
  })
  .meta({ id: "SegmentPatch" });
export type SegmentPatch = z.infer<typeof segmentPatchSchema>;

export const segmentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  type: z.enum(SEGMENT_TYPES).optional(),
  minAccess: z.enum(ACCESS_LEVELS).optional(),
});
export type SegmentListQuery = z.infer<typeof segmentListQuerySchema>;

/** One contact of a segment (or of a preview). */
export const segmentMemberSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    email: z.string().nullable(),
    emailStatus: z.string(),
    /** Static segments: when the contact was added. */
    addedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: "SegmentMember" });
export type SegmentMember = z.infer<typeof segmentMemberSchema>;

export const segmentMembersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
});
export type SegmentMembersQuery = z.infer<typeof segmentMembersQuerySchema>;

export const segmentMembersChangeSchema = z
  .object({ contactIds: z.array(z.uuid()).min(1).max(SEGMENT_MEMBER_BATCH_MAX) })
  .meta({ id: "SegmentMembersChange" });
export type SegmentMembersChange = z.infer<typeof segmentMembersChangeSchema>;

export const segmentMembersResultSchema = z
  .object({
    /** Contacts added or removed. Already present (or absent) contacts count as unchanged. */
    changed: z.number().int(),
    /** Ids skipped: unknown, deleted, or contacts you can't read. */
    skipped: z.array(z.uuid()),
    /** Contacts in the segment that you can read. */
    memberCount: z.number().int(),
  })
  .meta({ id: "SegmentMembersResult" });
export type SegmentMembersResult = z.infer<typeof segmentMembersResultSchema>;

export const segmentPreviewInputSchema = z
  .object({ filters: filterStateSchema })
  .meta({ id: "SegmentPreviewInput" });
export type SegmentPreviewInput = z.infer<typeof segmentPreviewInputSchema>;

export const segmentPreviewSchema = z
  .object({
    /** Matching contacts you can read. */
    count: z.number().int(),
    /** The first matching contacts (at most 10), sorted by name. */
    sample: z.array(segmentMemberSchema),
  })
  .meta({ id: "SegmentPreview" });
export type SegmentPreview = z.infer<typeof segmentPreviewSchema>;

export const segmentSnapshotInputSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional() })
  .meta({ id: "SegmentSnapshotInput" });
export type SegmentSnapshotInput = z.infer<typeof segmentSnapshotInputSchema>;

/** Where a segment is used: mailings (those you can read). */
export const segmentUsageSchema = z
  .object({
    mailings: z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string() })),
    /** Mailings that use the segment but that you can't read. */
    hidden: z.number().int(),
  })
  .meta({ id: "SegmentUsage" });
export type SegmentUsage = z.infer<typeof segmentUsageSchema>;
