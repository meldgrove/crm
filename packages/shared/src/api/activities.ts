import { z } from "zod";
import { RECORD_TYPES } from "../entities";
import { actorSchema } from "./common";

export const ACTIVITY_TYPES = [
  "note",
  "call",
  "attendance",
  "meeting",
  "email",
  "stage_change",
  "registration",
  "form_submission",
  "mailing",
  "system",
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
/** Types people can add by hand; the others are written by the system. */
export const MANUAL_ACTIVITY_TYPES = ["note", "call"] as const;
export type ManualActivityType = (typeof MANUAL_ACTIVITY_TYPES)[number];

export function isManualActivityType(type: string): type is ManualActivityType {
  return (MANUAL_ACTIVITY_TYPES as readonly string[]).includes(type);
}

/** Entries per timeline page. */
export const TIMELINE_PAGE_SIZE = 30;

export const activitySchema = z
  .object({
    id: z.uuid(),
    entityType: z.string(),
    entityId: z.uuid(),
    type: z.enum(ACTIVITY_TYPES),
    title: z.string().nullable(),
    body: z.string().nullable(),
    occurredAt: z.iso.datetime(),
    metadata: z.record(z.string(), z.unknown()),
    related: z.object({ type: z.string(), id: z.uuid() }).nullable(),
    actor: actorSchema,
    /** The current principal may edit or delete it (manual entries only). */
    canEdit: z.boolean(),
    canRetract: z.boolean().optional(),
    /**
     * The name of the record the entry belongs to when it is not the requested
     * one: a linked contact on an organization timeline (`include=contacts`).
     */
    entityLabel: z.string().nullable().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime().optional(),
  })
  .meta({ id: "Activity" });
export type Activity = z.infer<typeof activitySchema>;

export const activityInputSchema = z.object({
  entityType: z.enum(["contact", "organization", "deal", "event"]),
  entityId: z.uuid(),
  type: z.enum(MANUAL_ACTIVITY_TYPES),
  title: z.string().trim().max(500).nullable().optional(),
  body: z.string().trim().max(50_000).nullable().optional(),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
});
export type ActivityInput = z.infer<typeof activityInputSchema>;

export const activityPatchSchema = activityInputSchema
  .pick({ title: true, body: true, occurredAt: true })
  .partial();
export type ActivityPatch = z.infer<typeof activityPatchSchema>;

/**
 * The known activity types in a `types` query value (comma-separated, e.g.
 * `note,call`); unknown names are dropped.
 */
export function parseActivityTypes(value: string | string[] | null | undefined): ActivityType[] {
  const items = (Array.isArray(value) ? value : value ? [value] : []).flatMap((item) => item.split(","));
  const known = new Set<string>(ACTIVITY_TYPES);
  return [...new Set(items.map((item) => item.trim()).filter((item) => known.has(item)))] as ActivityType[];
}

/** Query of `GET /activities`. */
export const timelineQuerySchema = z.object({
  entityType: z.enum(RECORD_TYPES),
  entityId: z.uuid(),
  /** `nextCursor` of the previous page. */
  cursor: z.string().max(200).optional(),
  /** Only these types, comma-separated (e.g. `note,call`). */
  types: z.string().max(500).optional(),
  /** Organizations: also entries of the contacts linked to it that the principal can read. */
  include: z.enum(["contacts"]).optional(),
});
export type TimelineQuery = z.infer<typeof timelineQuerySchema>;

/** Timeline page: newest first, `cursor` continues after the last item. */
export const timelineSchema = z
  .object({ items: z.array(activitySchema), nextCursor: z.string().nullable() })
  .meta({ id: "Timeline" });
export type Timeline = z.infer<typeof timelineSchema>;
