import { z } from "zod";
import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { defineTask, type CronDefinition } from "../jobs/define";
import { getDb } from "../db/client";
import { emailAccounts, inboundMessages } from "../db/schema";
import { enqueue } from "../jobs/queue";
import { recoverInterruptedOutbound, sendOutbound } from "./send-outbound";
import { failInbound, processInbound } from "./inbound/process";
import { pollImapAccount } from "./inbound/imap";

/** Sends one queued message (transactional or one-to-one), within the account's send rate. */
const sendOutboundTask = defineTask(
  "email.send-outbound",
  z.object({ messageId: z.uuid() }),
  async ({ messageId }, helpers) => sendOutbound(messageId, helpers),
);

const recoverOutbound = defineTask(
  "email.recover-outbound",
  z.object({}).passthrough(),
  recoverInterruptedOutbound,
);

/** Processes one received message for email logging. */
const processInboundTask = defineTask(
  "email.process-inbound",
  z.object({ inboundId: z.uuid() }),
  async ({ inboundId }, helpers) => {
    const lastAttempt = helpers.job.attempts >= helpers.job.max_attempts;
    try {
      await processInbound(inboundId, { lastAttempt });
    } catch (error) {
      if (lastAttempt) await failInbound(inboundId, error);
      else throw error;
    }
  },
);

/** Every minute: one poll job per account that reads a mailbox over IMAP. */
const pollImap = defineTask("email.poll-imap", z.object({}).passthrough(), async () => {
  const db = getDb();
  const accounts = await db
    .select({ id: emailAccounts.id })
    .from(emailAccounts)
    .where(
      and(
        eq(emailAccounts.isActive, true),
        eq(emailAccounts.imapEnabled, true),
        isNotNull(emailAccounts.imapHost),
      ),
    );
  for (const account of accounts) {
    await enqueue(
      db,
      "email.poll-imap-account",
      { accountId: account.id },
      { jobKey: `imap-poll:${account.id}`, queueName: `imap:${account.id}`, maxAttempts: 1 },
    );
  }
});

const pollImapAccountTask = defineTask(
  "email.poll-imap-account",
  z.object({ accountId: z.uuid() }),
  async ({ accountId }) => {
    await pollImapAccount(accountId);
  },
);

/** Daily: forgets finished inbound messages (30 days) and failed ones (90 days). */
const cleanupInbound = defineTask("email.cleanup-inbound", z.object({}).passthrough(), async () => {
  const db = getDb();
  await db
    .delete(inboundMessages)
    .where(
      and(
        inArray(inboundMessages.status, ["processed", "ignored"]),
        lt(inboundMessages.receivedAt, sql`now() - interval '30 days'`),
      ),
    );
  await db
    .delete(inboundMessages)
    .where(
      and(
        eq(inboundMessages.status, "failed"),
        lt(inboundMessages.receivedAt, sql`now() - interval '90 days'`),
      ),
    );
});

export const emailTasks = [
  sendOutboundTask,
  recoverOutbound,
  processInboundTask,
  pollImap,
  pollImapAccountTask,
  cleanupInbound,
] as const;
export const emailCron: CronDefinition[] = [
  { task: "email.recover-outbound", match: "*/5 * * * *" },
  { task: "email.poll-imap", match: "* * * * *" },
  { task: "email.cleanup-inbound", match: "41 3 * * *" },
];
