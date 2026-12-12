import { and, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "../../db/client";
import { attendanceEvidence as evidence, attendanceOccurrences as occurrences } from "../../db/schema";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { syncEvent } from "./sources";
import { syncZoom, discover } from "./zoom";

export async function purge(db: Db) {
  await db
    .update(evidence)
    .set({ email: null, emailHash: null, state: "dismissed", version: sql`${evidence.version}+1` })
    .where(and(eq(evidence.state, "pending"), lt(evidence.updatedAt, sql`now()-interval '30 days'`)));
  await db.delete(occurrences).where(lt(occurrences.occurredAt, sql`now()-interval '730 days'`));
}
const empty = z.object({}).passthrough();
export const attendanceTasks = [
  defineTask("attendance.event", empty, async () => syncEvent(getDb())),
  defineTask("attendance.zoom", empty, async () => syncZoom(getDb())),
  defineTask(
    "attendance.discover",
    z.object({ sourceId: z.uuid(), meetingId: z.string().regex(/^[0-9]{9,11}$/) }),
    async ({ sourceId, meetingId }) => discover(getDb(), sourceId, meetingId),
  ),
  defineTask("attendance.purge", empty, async () => purge(getDb())),
] as const;
export const attendanceCron: CronDefinition[] = [
  { task: "attendance.event", match: "*/5 * * * *" },
  { task: "attendance.zoom", match: "* * * * *" },
  { task: "attendance.purge", match: "27 * * * *" },
];
