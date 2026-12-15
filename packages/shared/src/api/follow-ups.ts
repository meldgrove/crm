import { z } from "zod";
import { calendarDaySchema } from "../dates";
import { RECORD_TYPES } from "../entities";

export const followUpRecord = z.object({ entityType: z.enum(RECORD_TYPES), entityId: z.uuid() });
export type FollowUpRecord = z.infer<typeof followUpRecord>;

const fields = z.strictObject({
  action: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((text) => !text.includes("\0")),
  dueDate: calendarDaySchema,
  remind: z.boolean(),
});

export const followUpSchema = fields.extend({ dueDate: z.iso.date(), revision: z.uuid() });
export type FollowUp = z.infer<typeof followUpSchema>;
export const recordFollowUpSchema = z.object({ followUp: followUpSchema.nullable() });
export type RecordFollowUp = z.infer<typeof recordFollowUpSchema>;

/** null revision creates, null value completes. */
export const saveFollowUpSchema = z.strictObject({
  revision: z.uuid().nullable(),
  value: fields.nullable(),
});
export type SaveFollowUp = z.infer<typeof saveFollowUpSchema>;

// Hub may change only the date or complete the exact action it displayed.
export const changeDueSchema = z.strictObject({
  ...followUpRecord.shape,
  revision: z.uuid(),
  dueDate: calendarDaySchema.nullable(),
});
export type ChangeDue = z.infer<typeof changeDueSchema>;

export const myFollowUpsSchema = z.object({
  today: z.iso.date(),
  canWrite: z.boolean(),
  items: z.array(
    followUpRecord.extend({
      revision: z.uuid(),
      action: z.string(),
      dueDate: z.iso.date(),
      label: z.string(),
    }),
  ),
});
export type MyFollowUps = z.infer<typeof myFollowUpsSchema>;
