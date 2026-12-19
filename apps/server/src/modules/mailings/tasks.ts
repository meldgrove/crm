import { moduleEnabled } from "../../core/modules";
import { z } from "zod";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { deliverBatch, recoverInterruptedMailings } from "./delivery";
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
  async (payload) => {
    if (await moduleEnabled("mailings")) await deliverBatch(payload);
  },
);

/** Every minute: starts scheduled mailings that are due, as the person who scheduled them. */
const startDue = defineTask("mailings.start-due", z.object({}).passthrough(), async () => {
  if (await moduleEnabled("mailings")) await startDueMailings();
});

/** Every five minutes: mailings whose worker stopped during a send continue. */
const recoverInterrupted = defineTask(
  "mailings.recover-interrupted",
  z.object({}).passthrough(),
  async () => {
    if (await moduleEnabled("mailings")) await recoverInterruptedMailings();
  },
);

// Background tasks of the mailings module.
export const mailingTasks = [deliver, startDue, recoverInterrupted] as const;
export const mailingCron: CronDefinition[] = [
  { task: "mailings.start-due", match: "* * * * *" },
  { task: "mailings.recover-interrupted", match: "*/5 * * * *" },
];
