import { z } from "zod";
import { RECORD_TYPES } from "../entities";
import { actorSchema } from "./common";
import { refSchema } from "./records";

/**
 * `GET /dashboard`: the start page of the signed-in person. Everything is
 * limited to records they can read. Amounts are per currency (deals keep
 * their own currency).
 */

const recordRefSchema = z.object({ type: z.enum(RECORD_TYPES), id: z.uuid(), label: z.string() });

export const moneySchema = z.object({ currency: z.string(), total: z.number() });

export const dashboardDealSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  amount: z.number().nullable(),
  currency: z.string(),
  probability: z.number().int().nullable(),
  expectedCloseDate: z.string().nullable(),
  stage: z.object({ id: z.uuid(), name: z.string() }),
  /** Left out when the organization can't be read. */
  organization: refSchema.nullable(),
});
export type DashboardDeal = z.infer<typeof dashboardDealSchema>;

export const dashboardStageSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(["open", "won", "lost"]),
  color: z.string(),
  count: z.number().int(),
  totals: z.array(moneySchema),
});
export type DashboardStage = z.infer<typeof dashboardStageSchema>;

export const dashboardMeetingSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime().nullable(),
  location: z.string().nullable(),
  /** The person owns the meeting (otherwise they are a participant). */
  isOwner: z.boolean(),
});
export type DashboardMeeting = z.infer<typeof dashboardMeetingSchema>;

export const dashboardEventSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  startAt: z.iso.datetime(),
  timeZone: z.string(),
  capacity: z.number().int().nullable(),
  /** Registrations holding a place (registered or attended). */
  registered: z.number().int(),
  waitlisted: z.number().int(),
});
export type DashboardEvent = z.infer<typeof dashboardEventSchema>;

export const dashboardActivitySchema = z.object({
  id: z.uuid(),
  type: z.string(),
  title: z.string().nullable(),
  occurredAt: z.iso.datetime(),
  actor: actorSchema,
  record: recordRefSchema,
});
export type DashboardActivity = z.infer<typeof dashboardActivitySchema>;

export const dashboardRecordSchema = recordRefSchema.extend({ updatedAt: z.iso.datetime() });
export type DashboardRecord = z.infer<typeof dashboardRecordSchema>;

export const dashboardSchema = z
  .object({
    counts: z.object({
      contacts: z.number().int(),
      organizations: z.number().int(),
      openDeals: z.number().int(),
    }),
    /** The person's open deals. */
    myDeals: z.object({
      count: z.number().int(),
      totals: z.array(moneySchema.extend({ weighted: z.number() })),
      /** The next five by expected close date (deals without a date last). */
      next: z.array(dashboardDealSchema),
    }),
    /** The first active pipeline with its deals per stage; null when there is none. */
    pipeline: z.object({ id: z.uuid(), name: z.string(), stages: z.array(dashboardStageSchema) }).nullable(),
    /** Planned meetings the person owns or takes part in (as a contact with their email). */
    upcomingMeetings: z.array(dashboardMeetingSchema),
    /** Published events that have not ended. */
    upcomingEvents: z.array(dashboardEventSchema),
    /** The latest timeline entries on records the person can read. */
    recentActivity: z.array(dashboardActivitySchema),
    /** Records the person owns, last changed first. */
    myRecords: z.array(dashboardRecordSchema),
  })
  .meta({ id: "Dashboard" });
export type Dashboard = z.infer<typeof dashboardSchema>;
