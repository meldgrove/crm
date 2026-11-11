import { z } from "zod";
import type { MergeFieldDefinition } from "./email-merge";
import { recordMetaSchema, refSchema } from "./records";
import { LOCALES } from "../locales";

/**
 * Events: the event record, its sessions and registration questions,
 * registrations, invitations, email schedules and the report.
 *
 * Registration lifecycle (one rule set for the server and the web app):
 *
 * - `pending`: not confirmed yet. A public registration waits for the
 *   registrant to open the emailed confirmation link; an invitation waits for
 *   the contact's answer. Holds no place and gets no event mail.
 * - `registered`, `attended`, `no_show`: hold a place.
 * - `waitlisted`: waits for a place; promoted (oldest first) when one frees.
 * - `cancelled`: holds nothing; only staff can reinstate it.
 *
 * Invitations: a registration with `invitedAt` set (`source` = `invitation`
 * when the invitation created it). Until the contact answers it stays
 * `pending` with `rsvp` null; accepting takes a place (or the waitlist) and
 * sets `rsvp` = `accepted`, declining cancels it with `rsvp` = `declined`,
 * "maybe" keeps it pending.
 */

export const EVENT_STATUSES = ["draft", "published", "cancelled", "completed"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const REGISTRATION_STATUSES = [
  "pending",
  "registered",
  "waitlisted",
  "cancelled",
  "attended",
  "no_show",
] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

/** Statuses staff can set; `pending` comes only from public registration and invitations. */
export const STAFF_REGISTRATION_STATUSES = [
  "registered",
  "waitlisted",
  "attended",
  "no_show",
  "cancelled",
] as const;
export type StaffRegistrationStatus = (typeof STAFF_REGISTRATION_STATUSES)[number];

export const RSVP_VALUES = ["accepted", "declined", "maybe"] as const;
export type Rsvp = (typeof RSVP_VALUES)[number];

export const REGISTRATION_SOURCES = ["public", "staff", "invitation", "import", "api"] as const;

/** Statuses that hold one of the event's places. */
export const PLACE_STATUSES = ["registered", "attended", "no_show"] as const;

/** Statuses an event email schedule can address (never `pending`). */
export const AUDIENCE_STATUSES = ["registered", "waitlisted", "attended", "no_show", "cancelled"] as const;
export type AudienceStatus = (typeof AUDIENCE_STATUSES)[number];

export function holdsPlace(status: RegistrationStatus): boolean {
  return (PLACE_STATUSES as readonly string[]).includes(status);
}

/** The door page's one-tap check-in: registered, or already checked in (to undo). */
export function expectedAtDoor(status: RegistrationStatus): boolean {
  return status === "registered" || status === "attended";
}

/** Any registration but a cancelled one can be checked in (walk-ins included). */
export function mayCheckIn(status: RegistrationStatus): boolean {
  return status !== "cancelled";
}

/** An invitation that has not been answered with yes or no. */
export function isOpenInvitation(registration: { status: RegistrationStatus; invitedAt: string | null }) {
  return registration.status === "pending" && registration.invitedAt !== null;
}

/** Why the public registration form is not available (null: it is). */
export const REGISTRATION_STATES = [
  "open",
  "draft",
  "cancelled",
  "past",
  "closed",
  "deadline_passed",
  "full",
] as const;
export type RegistrationState = (typeof REGISTRATION_STATES)[number];

/** Reserved slugs: paths of the public event pages. */
export const RESERVED_SLUGS = ["confirm", "manage"] as const;
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MAX_LENGTH = 100;

/**
 * The slug a title suggests: lowercase ASCII words joined by hyphens
 * ("Sommerfest 2026: Gärten!" → "sommerfest-2026-garten").
 */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return slug || "event";
}

// ── Event ───────────────────────────────────────────────────────────────

export const registrationCountsSchema = z
  .object({
    pending: z.number().int(),
    registered: z.number().int(),
    waitlisted: z.number().int(),
    cancelled: z.number().int(),
    attended: z.number().int(),
    no_show: z.number().int(),
    /** Registrations that started as (or became) an invitation. */
    invited: z.number().int(),
  })
  .meta({ id: "RegistrationCounts" });
export type RegistrationCounts = z.infer<typeof registrationCountsSchema>;

export const REGISTRATION_FIELD_TYPES = [
  "text",
  "textarea",
  "select",
  "multi_select",
  "checkbox",
  "number",
  "phone",
] as const;
export type RegistrationFieldType = (typeof REGISTRATION_FIELD_TYPES)[number];

const optionSchema = z.object({
  value: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
});

export const sessionSchema = z
  .object({
    id: z.uuid(),
    eventId: z.uuid(),
    title: z.string(),
    description: z.string().nullable(),
    startAt: z.iso.datetime(),
    endAt: z.iso.datetime().nullable(),
    location: z.string().nullable(),
    speakers: z.string().nullable(),
    displayOrder: z.number().int(),
  })
  .meta({ id: "EventSession" });
export type EventSession = z.infer<typeof sessionSchema>;

const optionalText = (max = 500) => z.string().trim().max(max).nullable().optional();
const instant = z.iso.datetime({ offset: true });

export const sessionInputSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    description: optionalText(5000),
    startAt: instant,
    endAt: instant.nullable().optional(),
    location: optionalText(500),
    speakers: optionalText(1000),
  })
  .meta({ id: "EventSessionInput" });
export type EventSessionInput = z.infer<typeof sessionInputSchema>;
export const sessionPatchSchema = sessionInputSchema.partial().meta({ id: "EventSessionPatch" });
export type EventSessionPatch = z.infer<typeof sessionPatchSchema>;

export const REGISTRATION_FIELD_KEY = /^[a-z][a-z0-9_]{0,63}$/;
/** Keys of the built-in registration form fields; questions cannot use them. */
export const RESERVED_FIELD_KEYS = ["first_name", "last_name", "email", "consent", "name"] as const;

export const registrationFieldSchema = z
  .object({
    id: z.uuid(),
    eventId: z.uuid(),
    /** Permanent: answers are stored under it. */
    key: z.string(),
    label: z.string(),
    type: z.enum(REGISTRATION_FIELD_TYPES),
    options: z.array(optionSchema),
    isRequired: z.boolean(),
    displayOrder: z.number().int(),
  })
  .meta({ id: "EventRegistrationField" });
export type RegistrationField = z.infer<typeof registrationFieldSchema>;

export const registrationFieldInputSchema = z
  .object({
    /** Default: derived from the label. Cannot be changed later. */
    key: z.string().trim().regex(REGISTRATION_FIELD_KEY).optional(),
    label: z.string().trim().min(1).max(500),
    type: z.enum(REGISTRATION_FIELD_TYPES),
    options: z.array(optionSchema).max(100).optional(),
    isRequired: z.boolean().optional(),
  })
  .meta({ id: "EventRegistrationFieldInput" });
export type RegistrationFieldInput = z.infer<typeof registrationFieldInputSchema>;
export const registrationFieldPatchSchema = registrationFieldInputSchema
  .omit({ key: true })
  .partial()
  .meta({ id: "EventRegistrationFieldPatch" });
export type RegistrationFieldPatch = z.infer<typeof registrationFieldPatchSchema>;

/** Ids in their new order (every id of the event, once). */
export const orderSchema = z.object({ ids: z.array(z.uuid()).max(500) }).meta({ id: "EventItemOrder" });

export const eventSchema = recordMetaSchema
  .extend({
    title: z.string(),
    slug: z.string(),
    summary: z.string().nullable(),
    /** Sanitized HTML. */
    description: z.string().nullable(),
    eventType: z.string().nullable(),
    status: z.enum(EVENT_STATUSES),
    startAt: z.iso.datetime(),
    endAt: z.iso.datetime().nullable(),
    /** IANA time zone the event takes place in; dates are shown in it. */
    timeZone: z.string(),
    locale: z.enum(LOCALES),
    locationName: z.string().nullable(),
    locationAddress: z.string().nullable(),
    isOnline: z.boolean(),
    onlineUrl: z.string().nullable(),
    capacity: z.number().int().nullable(),
    registrationOpen: z.boolean(),
    registrationDeadline: z.iso.datetime().nullable(),
    waitlistEnabled: z.boolean(),
    requireConfirmation: z.boolean(),
    isListed: z.boolean(),
    coverImageUrl: z.string().nullable(),
    /** The public page (also for drafts, which answer 404 until published). */
    publicUrl: z.string(),
    /** Whether the public form accepts registrations now, or why not. */
    registrationState: z.enum(REGISTRATION_STATES),
    /** Places held (registered, attended, no-show), over every registration. */
    placesTaken: z.number().int(),
    /** Null without a capacity. */
    placesLeft: z.number().int().nullable(),
    /** Registrations per status, counting only contacts you can read. */
    counts: registrationCountsSchema,
    sessions: z.array(sessionSchema),
    registrationFields: z.array(registrationFieldSchema),
    /** Set on deleted events (only administrators can read them). */
    deletedAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: "Event" });
export type Event = z.infer<typeof eventSchema>;

const eventFields = {
  title: z.string().trim().min(1).max(300),
  /** URL name of the public page: a-z, 0-9 and hyphens. Default: from the title. */
  slug: z.string().trim().toLowerCase().max(SLUG_MAX_LENGTH).optional(),
  summary: optionalText(1000),
  /** Rich text; sanitized when saved. */
  description: z.string().max(100_000).nullable().optional(),
  eventType: optionalText(100),
  startAt: instant,
  endAt: instant.nullable().optional(),
  /** Default: the organization's time zone. */
  timeZone: z.string().trim().min(1).max(100).optional(),
  /** Language of the public page and registrant emails. Default: the organization's. */
  locale: z.enum(LOCALES).optional(),
  locationName: optionalText(300),
  locationAddress: optionalText(1000),
  isOnline: z.boolean().optional(),
  onlineUrl: z.url().max(2000).nullable().optional(),
  capacity: z.number().int().min(1).max(1_000_000).nullable().optional(),
  registrationOpen: z.boolean().optional(),
  registrationDeadline: instant.nullable().optional(),
  waitlistEnabled: z.boolean().optional(),
  requireConfirmation: z.boolean().optional(),
  isListed: z.boolean().optional(),
  coverImageUrl: z.url().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  ownerId: z.uuid().nullable().optional(),
  teamId: z.uuid().nullable().optional(),
};

export const eventCreateSchema = z.object(eventFields).meta({ id: "EventCreate" });
export type EventCreate = z.infer<typeof eventCreateSchema>;

/** Partial update. Send `version` to detect concurrent edits (409 on mismatch). */
export const eventPatchSchema = z
  .object({ ...eventFields, version: z.number().int().optional() })
  .partial()
  .meta({ id: "EventPatch" });
export type EventPatch = z.infer<typeof eventPatchSchema>;

/** A copy as a new draft: sessions and questions included, registrations and emails not. */
export const eventCloneSchema = z
  .object({
    title: z.string().trim().min(1).max(300).optional(),
    /** Moves the copy (and its sessions and deadline) to this start. */
    startAt: instant.optional(),
  })
  .meta({ id: "EventClone" });
export type EventClone = z.infer<typeof eventCloneSchema>;

export const eventTransitionSchema = z
  .object({ version: z.number().int().optional() })
  .meta({ id: "EventTransition" });

// ── Registrations ───────────────────────────────────────────────────────

export type AnswerValue = string | number | boolean | string[] | null;
const answerValueSchema = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(500)).max(100),
  z.null(),
]);
export const answersSchema = z.record(z.string(), answerValueSchema);

export const registrationSchema = z
  .object({
    id: z.uuid(),
    event: refSchema,
    contact: z.object({ id: z.uuid(), label: z.string(), email: z.string().nullable() }),
    status: z.enum(REGISTRATION_STATUSES),
    rsvp: z.enum(RSVP_VALUES).nullable(),
    answers: answersSchema,
    source: z.enum(REGISTRATION_SOURCES),
    locale: z.enum(LOCALES),
    /** A public registration matched an existing contact by its address, which the registrant did not prove. */
    unverifiedMatch: z.boolean(),
    invitedAt: z.iso.datetime().nullable(),
    confirmedAt: z.iso.datetime().nullable(),
    waitlistedAt: z.iso.datetime().nullable(),
    /** 1 for the next registration to move up; null unless waitlisted. */
    waitlistPosition: z.number().int().nullable(),
    checkedInAt: z.iso.datetime().nullable(),
    cancelledAt: z.iso.datetime().nullable(),
    registeredAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "EventRegistration" });
export type Registration = z.infer<typeof registrationSchema>;

export const REGISTRATION_SORTS = ["registeredAt", "name", "status"] as const;

export const registrationListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  /** Name or email address. */
  q: z.string().trim().max(200).optional(),
  status: z.enum(REGISTRATION_STATUSES).optional(),
  /** `true`: invitations only. */
  invited: z.enum(["true", "false"]).optional(),
  sort: z.enum(REGISTRATION_SORTS).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
});
export type RegistrationListQuery = z.infer<typeof registrationListQuerySchema>;

export const registrationListSchema = z
  .object({
    items: z.array(registrationSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    /** Per status over the registrations you can read (search and filters not applied). */
    counts: registrationCountsSchema,
    capacity: z.number().int().nullable(),
    placesTaken: z.number().int(),
  })
  .meta({ id: "EventRegistrationList" });
export type RegistrationList = z.infer<typeof registrationListSchema>;

export const registrationCreateSchema = z
  .object({
    contactId: z.uuid(),
    /**
     * Default `registered`. A full event puts a new registration on the
     * waitlist when it has one, and refuses it otherwise.
     */
    status: z.enum(STAFF_REGISTRATION_STATUSES).optional(),
    rsvp: z.enum(RSVP_VALUES).nullable().optional(),
    answers: answersSchema.optional(),
    /** Email the contact a confirmation (registered or waitlisted). Default false. */
    notify: z.boolean().optional(),
  })
  .meta({ id: "EventRegistrationCreate" });
export type RegistrationCreate = z.infer<typeof registrationCreateSchema>;

/**
 * Status, RSVP and answers. Answers merge into the stored ones (null removes
 * one). An RSVP without a status answers an open invitation: `accepted` takes a
 * place (or the waitlist), `declined` cancels it.
 */
export const registrationPatchSchema = z
  .object({
    status: z.enum(STAFF_REGISTRATION_STATUSES).optional(),
    rsvp: z.enum(RSVP_VALUES).nullable().optional(),
    answers: answersSchema.optional(),
  })
  .meta({ id: "EventRegistrationPatch" });
export type RegistrationPatch = z.infer<typeof registrationPatchSchema>;

export const registrationExportSchema = z
  .object({
    q: z.string().trim().max(200).optional(),
    status: z.enum(REGISTRATION_STATUSES).optional(),
    invited: z.enum(["true", "false"]).optional(),
  })
  .meta({ id: "EventRegistrationExport" });
export type RegistrationExport = z.infer<typeof registrationExportSchema>;

/** A contact's registrations, for the contact page. */
export const contactRegistrationsQuerySchema = z.object({ contactId: z.uuid() });
export const contactRegistrationSchema = registrationSchema
  .extend({ eventStartAt: z.iso.datetime(), eventTimeZone: z.string(), eventStatus: z.enum(EVENT_STATUSES) })
  .meta({ id: "ContactEventRegistration" });
export type ContactRegistration = z.infer<typeof contactRegistrationSchema>;
export const contactRegistrationsSchema = z.object({ items: z.array(contactRegistrationSchema) });

// ── Email schedules and invitations ─────────────────────────────────────

export const EMAIL_SCHEDULE_KINDS = ["invitation", "reminder", "followup"] as const;
export type EmailScheduleKind = (typeof EMAIL_SCHEDULE_KINDS)[number];
export const EMAIL_SCHEDULE_STATUSES = ["pending", "processing", "prepared", "cancelled", "failed"] as const;
export type EmailScheduleStatus = (typeof EMAIL_SCHEDULE_STATUSES)[number];

export const emailScheduleSchema = z
  .object({
    id: z.uuid(),
    eventId: z.uuid(),
    kind: z.enum(EMAIL_SCHEDULE_KINDS),
    /** Registration statuses, or a segment (invitations). */
    statuses: z.array(z.enum(AUDIENCE_STATUSES)),
    segment: refSchema.nullable(),
    template: refSchema.nullable(),
    subject: z.string(),
    bodyHtml: z.string(),
    scheduledAt: z.iso.datetime(),
    status: z.enum(EMAIL_SCHEDULE_STATUSES),
    /** The mailing it prepared (`/mailings/{id}`). */
    mailingId: z.uuid().nullable(),
    lastError: z.string().nullable(),
    /** Waits for this invitation run to register every contact first. */
    invitationId: z.uuid().nullable(),
    createdBy: refSchema.nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "EventEmailSchedule" });
export type EmailSchedule = z.infer<typeof emailScheduleSchema>;

const scheduleContent = {
  subject: z.string().trim().min(1).max(500),
  /** Rich text with merge fields; sanitized when saved. */
  bodyHtml: z.string().min(1).max(200_000),
  templateId: z.uuid().nullable().optional(),
  scheduledAt: instant,
};

export const emailScheduleCreateSchema = z
  .object({
    kind: z.enum(EMAIL_SCHEDULE_KINDS),
    /** The audience: registration statuses, or `segmentId`. */
    statuses: z.array(z.enum(AUDIENCE_STATUSES)).max(AUDIENCE_STATUSES.length).optional(),
    segmentId: z.uuid().nullable().optional(),
    ...scheduleContent,
  })
  .meta({ id: "EventEmailScheduleCreate" });
export type EmailScheduleCreate = z.infer<typeof emailScheduleCreateSchema>;

export const emailSchedulePatchSchema = emailScheduleCreateSchema
  .partial()
  .meta({ id: "EventEmailSchedulePatch" });
export type EmailSchedulePatch = z.infer<typeof emailSchedulePatchSchema>;

export const INVITATION_STATUSES = ["pending", "running", "done", "failed", "cancelled"] as const;

export const invitationSchema = z
  .object({
    id: z.uuid(),
    eventId: z.uuid(),
    segment: refSchema.nullable(),
    status: z.enum(INVITATION_STATUSES),
    total: z.number().int(),
    invitedCount: z.number().int(),
    skippedCount: z.number().int(),
    lastError: z.string().nullable(),
    scheduleId: z.uuid().nullable(),
    createdBy: refSchema.nullable(),
    createdAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: "EventInvitation" });
export type Invitation = z.infer<typeof invitationSchema>;

export const inviteSchema = z
  .object({
    segmentId: z.uuid(),
    /** The invitation email, sent once everyone is registered (default: now). */
    email: z
      .object({
        subject: scheduleContent.subject,
        bodyHtml: scheduleContent.bodyHtml,
        templateId: scheduleContent.templateId,
        scheduledAt: instant.optional(),
      })
      .optional(),
  })
  .meta({ id: "EventInvite" });
export type InviteInput = z.infer<typeof inviteSchema>;

// ── Report ──────────────────────────────────────────────────────────────

export const eventReportSchema = z
  .object({
    counts: registrationCountsSchema,
    rsvp: z.object({
      accepted: z.number().int(),
      declined: z.number().int(),
      maybe: z.number().int(),
      none: z.number().int(),
    }),
    capacity: z.number().int().nullable(),
    placesTaken: z.number().int(),
    /** attended ÷ (registered + attended + no-show); null before anyone holds a place. */
    attendanceRate: z.number().nullable(),
    /** Registrations by day in the event's time zone (confirmation day for confirmed ones). */
    registrationsPerDay: z.array(z.object({ date: z.iso.date(), count: z.number().int() })),
  })
  .meta({ id: "EventReport" });
export type EventReport = z.infer<typeof eventReportSchema>;

// ── Merge fields of event emails ────────────────────────────────────────

export const EVENT_MERGE_FIELDS = [
  { key: "event.title", label: { en: "Event title", de: "Titel der Veranstaltung" }, example: "Summer fair" },
  { key: "event.date", label: { en: "Event date", de: "Datum" }, example: "Saturday, 12 June 2027" },
  { key: "event.startTime", label: { en: "Start time", de: "Beginn" }, example: "14:00" },
  { key: "event.endTime", label: { en: "End time", de: "Ende" }, example: "18:00" },
  { key: "event.timeZone", label: { en: "Time zone", de: "Zeitzone" }, example: "Europe/Vienna" },
  { key: "event.location", label: { en: "Location", de: "Ort" }, example: "Community hall" },
  { key: "event.address", label: { en: "Address", de: "Adresse" }, example: "1 Example Street" },
  {
    key: "event.onlineUrl",
    label: { en: "Online link", de: "Online-Link" },
    example: "https://meet.example.org/summer",
  },
  {
    key: "event.url",
    label: { en: "Event page", de: "Veranstaltungsseite" },
    example: "https://crm.example.org/public/events/summer-fair",
  },
  {
    key: "registration.status",
    label: { en: "Registration status", de: "Anmeldestatus" },
    example: "Registered",
  },
  {
    key: "registration.manageUrl",
    label: { en: "Manage registration link", de: "Link zur Anmeldung" },
    example: "https://crm.example.org/public/events/manage?token=example",
  },
] as const satisfies readonly MergeFieldDefinition[];
