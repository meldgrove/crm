import { z } from "zod";

export const archiveQuerySchema = z.object({
  after: z.uuid().optional(),
});
export const appointmentSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  startAt: z.iso.datetime().nullable(),
  endAt: z.iso.datetime().nullable(),
});
export const appointmentListSchema = z.object({
  items: z.array(appointmentSummarySchema),
  next: z.uuid().nullable(),
});
export type AppointmentList = z.infer<typeof appointmentListSchema>;
export const appointmentDetailSchema = appointmentSummarySchema.extend({
  status: z.string(),
  description: z.string().nullable(),
  notes: z.string().nullable(),
  location: z.string().nullable(),
  entries: z.array(
    z.object({ title: z.string().nullable(), body: z.string().nullable(), occurredAt: z.string() }),
  ),
  links: z.array(z.object({ type: z.enum(["contact", "organization", "deal"]), id: z.uuid() })),
});
export type AppointmentDetail = z.infer<typeof appointmentDetailSchema>;

// Deliberately separate from note/call writes and external attendance feeds.
// A source identifies one chosen occurrence, never an entire calendar.
export const meetingEntrySchema = z.strictObject({
  operationId: z.uuid(),
  contactId: z.uuid(),
  source: z.enum(["manual", "hub", "calendar"]),
  sourceRef: z.string().trim().min(1).max(2048).nullable(),
  title: z.string().trim().min(1).max(250),
  text: z.string().trim().max(4000),
  occurredAt: z.iso.datetime({ offset: true }),
});
export type MeetingEntry = z.infer<typeof meetingEntrySchema>;
export const meetingPreviewSchema = z.object({
  contact: z.object({ id: z.uuid(), name: z.string() }),
  entry: meetingEntrySchema,
  organizationWide: z.boolean(),
  expiresAt: z.iso.datetime(),
  confirmation: z.string(),
});
export type MeetingPreview = z.infer<typeof meetingPreviewSchema>;
export const confirmedMeetingSchema = z.strictObject({
  entry: meetingEntrySchema,
  expiresAt: z.iso.datetime(),
  confirmation: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  confirmed: z.literal(true),
});
export type ConfirmedMeeting = z.infer<typeof confirmedMeetingSchema>;
export const meetingReceiptSchema = z.object({ activityId: z.uuid(), replayed: z.boolean() });
export type MeetingReceipt = z.infer<typeof meetingReceiptSchema>;
