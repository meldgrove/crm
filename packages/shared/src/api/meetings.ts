import { z } from "zod";
import { recordMetaSchema, refSchema } from "./records";

/**
 * Meetings: a date with contacts (participants), organizations and
 * optionally a deal. Description and notes are rich text (sanitized HTML).
 */
export const MEETING_STATUSES = ["planned", "completed", "cancelled"] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

/** Most participants and organizations a meeting can have. */
export const MAX_MEETING_PARTICIPANTS = 200;
export const MAX_MEETING_ORGANIZATIONS = 100;

const optionalText = (max = 500) => z.string().trim().max(max).nullable().optional();
const instant = z.iso.datetime({ offset: true });

export const meetingParticipantSchema = z
  .object({ id: z.uuid(), label: z.string(), email: z.string().nullable() })
  .meta({ id: "MeetingParticipant" });
export type MeetingParticipant = z.infer<typeof meetingParticipantSchema>;

export const meetingSchema = recordMetaSchema
  .extend({
    title: z.string(),
    /** Rich text (sanitized HTML). */
    description: z.string().nullable(),
    status: z.enum(MEETING_STATUSES),
    startAt: z.iso.datetime().nullable(),
    endAt: z.iso.datetime().nullable(),
    location: z.string().nullable(),
    meetingUrl: z.string().nullable(),
    /** Rich text (sanitized HTML). */
    notes: z.string().nullable(),
    deal: refSchema.nullable(),
    /** Participating contacts the principal can read. */
    participants: z.array(meetingParticipantSchema),
    /** Linked organizations the principal can read. */
    organizations: z.array(refSchema),
    /** Set on deleted meetings (only administrators can read them). */
    deletedAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: "Meeting" });
export type Meeting = z.infer<typeof meetingSchema>;

const meetingFields = {
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).nullable().optional(),
  status: z.enum(MEETING_STATUSES).optional(),
  startAt: instant,
  endAt: instant.nullable().optional(),
  location: optionalText(500),
  /** An http(s) link, e.g. to a video call. */
  meetingUrl: optionalText(2000),
  notes: z.string().max(200_000).nullable().optional(),
  dealId: z.uuid().nullable().optional(),
  ownerId: z.uuid().nullable().optional(),
  teamId: z.uuid().nullable().optional(),
};

export const meetingCreateSchema = z
  .object({
    ...meetingFields,
    /** Participating contacts (read access to each). */
    contactIds: z.array(z.uuid()).max(MAX_MEETING_PARTICIPANTS).optional(),
    /** Linked organizations (read access to each). */
    organizationIds: z.array(z.uuid()).max(MAX_MEETING_ORGANIZATIONS).optional(),
  })
  .meta({ id: "MeetingCreate" });
export type MeetingCreate = z.infer<typeof meetingCreateSchema>;

/** Partial update. Send `version` to detect concurrent edits (409 on mismatch). */
export const meetingPatchSchema = z
  .object({
    ...meetingFields,
    title: meetingFields.title.optional(),
    startAt: instant.optional(),
    version: z.number().int().optional(),
  })
  .meta({ id: "MeetingPatch" });
export type MeetingPatch = z.infer<typeof meetingPatchSchema>;

/** `PUT /meetings/{id}/participants`: the participants the principal can see become exactly these. */
export const meetingParticipantsInputSchema = z
  .object({
    contactIds: z.array(z.uuid()).max(MAX_MEETING_PARTICIPANTS),
    version: z.number().int().optional(),
  })
  .meta({ id: "MeetingParticipantsInput" });
export type MeetingParticipantsInput = z.infer<typeof meetingParticipantsInputSchema>;

/** `PUT /meetings/{id}/organizations`: the organizations the principal can see become exactly these. */
export const meetingOrganizationsInputSchema = z
  .object({
    organizationIds: z.array(z.uuid()).max(MAX_MEETING_ORGANIZATIONS),
    version: z.number().int().optional(),
  })
  .meta({ id: "MeetingOrganizationsInput" });
export type MeetingOrganizationsInput = z.infer<typeof meetingOrganizationsInputSchema>;

/** A meeting in short, as related lists show it. */
export const meetingSummarySchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    status: z.enum(MEETING_STATUSES),
    startAt: z.iso.datetime().nullable(),
    endAt: z.iso.datetime().nullable(),
    location: z.string().nullable(),
    meetingUrl: z.string().nullable(),
    participantCount: z.number().int(),
  })
  .meta({ id: "MeetingSummary" });
export type MeetingSummary = z.infer<typeof meetingSummarySchema>;

/** Query of `GET /meetings/related`: exactly one of the record ids. */
export const relatedMeetingsQuerySchema = z.object({
  contactId: z.uuid().optional(),
  organizationId: z.uuid().optional(),
  dealId: z.uuid().optional(),
  /** Most meetings per group (upcoming, past). */
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type RelatedMeetingsQuery = z.infer<typeof relatedMeetingsQuerySchema>;

/** Upcoming meetings (soonest first, including ones in progress) and past ones (latest first). */
export const relatedMeetingsSchema = z
  .object({
    upcoming: z.array(meetingSummarySchema),
    past: z.array(meetingSummarySchema),
    upcomingTotal: z.number().int(),
    pastTotal: z.number().int(),
  })
  .meta({ id: "RelatedMeetings" });
export type RelatedMeetings = z.infer<typeof relatedMeetingsSchema>;

/** `POST /meetings/{id}/invite`: a calendar invitation to participants with an email address. */
export const meetingInviteSchema = z
  .object({
    /** Only these participants (default: every participant you can see). */
    contactIds: z.array(z.uuid()).max(MAX_MEETING_PARTICIPANTS).optional(),
    /** A personal message above the meeting details (plain text). */
    message: z.string().trim().max(5000).nullable().optional(),
  })
  .meta({ id: "MeetingInvite" });
export type MeetingInvite = z.infer<typeof meetingInviteSchema>;

export const meetingInviteResultSchema = z
  .object({
    /** Invitations queued, one per recipient. */
    queued: z.number().int(),
    recipients: z.array(z.object({ contactId: z.uuid(), name: z.string(), email: z.string() })),
    /** Participants without an email address. */
    skipped: z.array(z.object({ contactId: z.uuid(), name: z.string() })),
  })
  .meta({ id: "MeetingInviteResult" });
export type MeetingInviteResult = z.infer<typeof meetingInviteResultSchema>;
