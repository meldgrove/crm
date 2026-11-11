import { z } from "zod";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { deliverBatch } from "./delivery";
import { startDueMailings } from "./service";

/** Sends one batch of a mailing's recipients (queue `mailings:<account>`). */
const deliver = defineTask(
  "mailings.deliver",
  z.object({
    mailingId: z.uuid(),
    recipientIds: z.array(z.uuid()).min(1).max(200),
    /** Names the batch (job key); continuations keep it. */
    batch: z.string().max(100),
    /** Continuations without progress so far (temporary failures). */
    round: z.number().int().min(1).max(100).default(1),
  }),
  async (payload) => deliverBatch(payload),
);

/** Every minute: starts scheduled mailings that are due, as the person who scheduled them. */
const startDue = defineTask("mailings.start-due", z.object({}).passthrough(), async () => {
  await startDueMailings();
});

// Background tasks of the mailings module.
export const mailingTasks = [deliver, startDue] as const;
export const mailingCron: CronDefinition[] = [{ task: "mailings.start-due", match: "* * * * *" }];
