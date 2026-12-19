import { z } from "zod";

// CRM 0.3 no-shows keep their seat. This does not grant check-in or meeting access.
export const seatStates: readonly string[] = ["registered", "attended", "no_show"];

const short = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .regex(/^\P{Cc}+$/u);
const title = short(180);
export const email = z.string().trim().max(254).email().toLowerCase();
const field = z
  .strictObject({
    id: z.uuid(),
    type: z.enum(["text", "textarea", "single", "multiple", "checkbox"]),
    label: short(200),
    required: z.boolean(),
    options: z.array(short(120)).min(2).max(30).optional(),
  })
  .refine((f) => {
    if (f.type !== "single" && f.type !== "multiple") return !f.options;
    return f.options && new Set(f.options.map((s) => s.toLowerCase())).size === f.options.length;
  });
export type Field = z.infer<typeof field>;
const session = z.strictObject({
  title,
  starts: z.iso.datetime(),
  ends: z.iso.datetime(),
  capacity: z.number().int().min(1).max(100000),
  location: short(300).or(z.literal("")).default(""),
  meetingUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      if (!value) return true;
      if (!/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
      const url = URL.parse(value);
      return url && !url.username && !url.password;
    })
    .default(""),
});
export type SessionInput = z.infer<typeof session>;
const validTime = (s: SessionInput) => Date.parse(s.ends) > Date.parse(s.starts);
const hours = z.int().min(0).max(8760);
export const draft = z.strictObject({
  title,
  reminderHours: hours.default(24),
  rsvpHours: hours.default(0),
  description: z.string().trim().max(4000).default(""),
  visibility: z.enum(["public", "invitation"]),
  question: z.string().trim().max(200).default(""),
  fields: z
    .array(field)
    .max(20)
    .refine((items) => new Set(items.map((f) => f.id)).size === items.length)
    .default([]),
  sessions: z.array(session.refine(validTime)).min(1).max(100),
});
export const revision = z.int().positive();
export const edit = draft.omit({ question: true }).extend({
  revision,
  reminderHours: hours.optional(),
  rsvpHours: hours.optional(),
  fields: draft.shape.fields.removeDefault(),
  sessions: z
    .array(session.extend({ id: z.uuid().optional() }).refine(validTime))
    .min(1)
    .max(100),
});
export const signup = z.strictObject({
  revision: revision.optional(),
  email,
  name: title,
  answer: z.string().trim().max(1000).default(""),
  answers: z
    .record(z.uuid(), z.union([z.string().trim().max(1000), z.array(z.string().max(120)).max(30)]))
    .default({}),
  token: z.string().max(120).optional(),
});
export type Answers = z.infer<typeof signup>["answers"];

export type Draft = z.infer<typeof draft>;
export type Edit = z.infer<typeof edit>;
export const transitionSchema = z.strictObject({
  status: z.enum(["published", "completed", "cancelled"]),
  revision,
});
export const deleteDraftSchema = z.strictObject({ revision });
export const inviteSchema = z.strictObject({ email });
export const participantSchema = z.strictObject({
  action: z.enum(["check-in", "undo", "cancel", "reissue"]),
});
const addresses = z.array(z.string().trim().max(512)).min(1).max(500);
export const bulkSchema = z.union([
  z.strictObject({ action: z.enum(["preview", "send"]), revision, emails: addresses }),
  z.strictObject({ action: z.literal("preview"), revision, segmentId: z.uuid() }),
  z.strictObject({ action: z.literal("send"), revision, segmentId: z.uuid(), emails: addresses }),
]);
export type BulkRequest = z.infer<typeof bulkSchema>;

const summary = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.enum(["draft", "published", "completed", "cancelled"]),
  visibility: z.enum(["public", "invitation"]),
});
export const listingSchema = z.object({
  events: z.array(summary),
  staff: z.object({
    id: z.uuid(),
    name: z.string().nullable(),
    role: z.enum(["admin", "superadmin", "organizer"]),
  }),
  canInviteSegments: z.boolean(),
});
export type Listing = z.infer<typeof listingSchema>;
export const idResultSchema = z.object({ id: z.uuid() });
const storedSession = z.object({
  id: z.uuid(),
  title: z.string(),
  starts: z.iso.datetime(),
  ends: z.iso.datetime(),
  capacity: z.number().int(),
  location: z.string(),
  meetingUrl: z.string(),
});
export type Session = z.infer<typeof storedSession>;
const storedEvent = summary.extend({
  description: z.string(),
  question: z.string(),
  fields: z.array(field),
  revision,
  reminder_hours: hours,
  rsvp_hours: hours,
});
export type EventRecord = z.infer<typeof storedEvent>;
const delivery = z.object({
  kind: z.string(),
  status: z.enum(["sent", "failed", "retrying", "scheduled", "queued", "skipped", "unknown", "sending"]),
  due: z.string(),
  sent: z.string().nullable(),
  attempts: z.number().int(),
});
export type Delivery = z.infer<typeof delivery>;
const person = z.object({
  id: z.uuid(),
  occurrence_id: z.uuid(),
  email: z.string().nullable(),
  answers: signup.shape.answers,
  deliveries: z.array(delivery),
  needsLink: z.boolean().optional(),
  name: z.string(),
  state: z.string(),
  answer: z.string(),
});
export type Person = z.infer<typeof person>;
export const detailsSchema = z.object({
  publicUrl: z.string(),
  event: storedEvent,
  sessions: z.array(storedSession),
  people: z.array(person),
});
export type Details = z.infer<typeof detailsSchema>;
export type PublicPage = {
  event: Omit<EventRecord, "reminder_hours" | "rsvp_hours">;
  sessions: Omit<Session, "capacity">[];
  person?: { email: string | null; state: string };
};
const invitationRow = z.object({
  email: z.string(),
  status: z.enum(["ready", "invalid", "duplicate", "existing", "suppressed"]),
});
export type InvitationRow = z.infer<typeof invitationRow>;
export const invitationResultSchema = z.object({ rows: z.array(invitationRow), queued: z.number().int() });
export const contactEventsSchema = z.object({
  items: z.array(
    z.object({
      eventId: z.uuid(),
      title: z.string(),
      session: z.string(),
      starts: z.iso.datetime(),
      state: z.string(),
    }),
  ),
});
export type ContactEvents = z.infer<typeof contactEventsSchema>;
