import { z } from "zod";

export const attendanceProvider = z.enum(["event", "zoom"]);
export type AttendanceProvider = z.infer<typeof attendanceProvider>;
const secret = z.string().trim().min(1).max(2048);
const id = z.string().trim().min(1).max(128);
const meetingId = z.string().regex(/^[0-9]{9,11}$/);
const audience = z.enum(["admins", "team"]).nullable();
const issue = z.enum(["credentials", "report", "unavailable"]).nullable();
const version = z.int().positive();

export const attendanceSettingSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("event"),
    origin: z.url({ protocol: /^https$/ }).max(512),
    token: secret.optional(),
  }),
  z.strictObject({
    action: z.literal("zoom"),
    accountId: id,
    clientId: id,
    clientSecret: secret.optional(),
    webhookSecret: secret.optional(),
    meetingIds: z.array(meetingId).max(100),
  }),
  z.strictObject({ action: z.literal("disconnect"), provider: attendanceProvider }),
  z.strictObject({
    action: z.literal("approve"),
    id: z.uuid(),
    version,
    title: z.string().trim().min(1).max(160).nullable(),
    audience,
    teamId: z.uuid().nullable(),
    eventOccurrenceId: z.uuid().nullable(),
  }),
  z.strictObject({ action: z.literal("retry"), id: z.uuid() }),
  z.strictObject({ action: z.literal("discover"), meetingId }),
]);
export type AttendanceSetting = z.infer<typeof attendanceSettingSchema>;

export const attendanceSettingsSchema = z.object({
  sources: z.array(
    z.object({
      provider: attendanceProvider,
      account: z.string(),
      clientId: z.string().nullable(),
      meetingIds: z.array(z.string()),
      checkedAt: z.iso.datetime().nullable(),
      issue,
    }),
  ),
  occurrences: z.array(
    z.object({
      id: z.uuid(),
      provider: attendanceProvider,
      ref: z.string(),
      meetingId: z.string().nullable(),
      occurredAt: z.iso.datetime(),
      sourceUrl: z.url(),
      title: z.string().nullable(),
      audience,
      teamId: z.uuid().nullable(),
      eventOccurrenceId: z.uuid().nullable(),
      version,
      issue,
      pending: z.number(),
      linked: z.number(),
    }),
  ),
});
export type AttendanceSettings = z.infer<typeof attendanceSettingsSchema>;
export type AttendanceOccurrence = AttendanceSettings["occurrences"][number];
export const reviewQuerySchema = z.object({ occurrenceId: z.uuid(), after: z.uuid().optional() });
export const reviewPageSchema = z.object({
  items: z.array(
    z.object({ id: z.uuid(), version, participantRef: z.string(), email: z.string().nullable() }),
  ),
  next: z.uuid().nullable(),
});
export type ReviewPage = z.infer<typeof reviewPageSchema>;
export const reviewDecisionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("link"), version, contactId: z.uuid() }),
  z.strictObject({
    action: z.literal("create"),
    version,
    firstName: z.string().trim().max(200),
    lastName: z.string().trim().max(200),
  }),
  z.strictObject({ action: z.literal("dismiss"), version }),
]);
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;
export const attendanceLinksSchema = z.array(
  z.object({ provider: attendanceProvider, url: z.url({ protocol: /^https$/ }) }),
);
export const reopenSchema = z.strictObject({ contactId: z.uuid() });
