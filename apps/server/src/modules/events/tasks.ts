import { z } from "zod";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { processInvitation } from "./invitations";
import { processDueSchedules } from "./schedules";

/** Every minute: prepares due event email schedules as mailings. */
const processEmailSchedules = defineTask(
  "events.process-email-schedules",
  z.object({}).passthrough(),
  async () => {
    await processDueSchedules();
  },
);

/** Registers a segment's contacts as invited (one invitation run; resumable). */
const invite = defineTask("events.invite", z.object({ invitationId: z.uuid() }), async ({ invitationId }) =>
  processInvitation(invitationId),
);

// Background tasks of the events module.
export const eventTasks = [processEmailSchedules, invite] as const;
export const eventCron: CronDefinition[] = [{ task: "events.process-email-schedules", match: "* * * * *" }];
