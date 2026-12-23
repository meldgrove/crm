import { and, eq, inArray, lt, sql, TransactionRollbackError } from "drizzle-orm";
import type { JobHelpers } from "graphile-worker";
import type { Actor } from "@crm/shared/attribution";
import { getDb, type DbOrTx } from "../db/client";
import { contacts, outboundMessages, users } from "../db/schema";
import { enqueue } from "../jobs/queue";
import { logger } from "../logger";
import { handOff, INTERRUPTED, INTERRUPTED_AFTER } from "./handoff";
import { pinnedSender, resolveSender, type OutgoingMessage, type Sender } from "./transport";
import { recordEmail } from "./log";

type OutboundMessage = typeof outboundMessages.$inferSelect;

async function actorFor(db: DbOrTx, userId: string | null): Promise<Actor> {
  if (userId) {
    const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    if (user) return { kind: "user", id: userId, label: user.name };
  }
  return { kind: "system", id: null, label: "Email" };
}

/** Records a sent (or finally failed, or unclear) message in the email log and on its contacts' timelines. */
async function logOutbound(
  db: DbOrTx,
  message: OutboundMessage,
  sender: Sender,
  outcome: { status: "sent" | "failed" | "unknown"; error?: string | null },
): Promise<string> {
  const readLinks = async () => {
    const [{ contactId, contactLinks } = message] = await db
      .select({ contactId: outboundMessages.contactId, contactLinks: outboundMessages.contactLinks })
      .from(outboundMessages)
      .where(eq(outboundMessages.id, message.id));
    return [...(contactId ? [{ contactId, role: "to" as const }] : []), ...contactLinks];
  };
  // A contact can be merged while the message is sent: wait for the merge, then read the links again.
  const before = (await readLinks()).map((link) => link.contactId);
  await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(inArray(contacts.id, before))
    .orderBy(contacts.id)
    .for("no key update");
  return recordEmail(db, {
    direction: "outbound",
    origin: "sent",
    status: outcome.status,
    messageId: message.messageId,
    inReplyTo: message.inReplyTo,
    from: { email: sender.fromEmail, name: message.fromName ?? sender.fromName },
    to: [{ email: message.toEmail, name: message.toName }, ...message.toMore],
    cc: message.cc,
    subject: message.subject,
    bodyText: message.bodyText,
    bodyHtml: message.bodyHtml,
    userId: message.userId,
    accountId: sender.account?.id ?? null,
    teamId: sender.account?.teamId ?? message.teamId,
    templateId: message.templateId,
    error: outcome.error ?? null,
    contacts: await readLinks(),
    actor: await actorFor(db, message.userId),
  });
}

/** Attempts to send one message before it fails, counted across rescheduled jobs. */
const MAX_ATTEMPTS = 8;

/**
 * Sends one queued message (task `email.send-outbound`) through `handOff`.
 * While its account can't send yet, the job is rescheduled, not failed. While
 * its account is switched off, a message is tried again like after any other
 * failure, but never goes out through another account.
 * Messages with `logToTimeline` are stored in the email log when sent, or
 * when they failed for good. A message the mail server got but did not
 * confirm becomes `unknown`: it may have arrived, so it is not sent again.
 */
export async function sendOutbound(
  payload: { messageId: string; pinnedAccountId?: string | null },
  helpers: Pick<JobHelpers, "job">,
): Promise<void> {
  const { messageId, pinnedAccountId } = payload;
  const db = getDb();
  const [message] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, messageId));
  // A retried job must never repeat an interrupted handoff or a calendar send.
  if (!message || message.status !== "pending" || message.kind === "meeting_invitation") return;
  const thisAttempt = (status: OutboundMessage["status"]) =>
    and(
      eq(outboundMessages.id, messageId),
      eq(outboundMessages.attempts, message.attempts),
      eq(outboundMessages.status, status),
    );
  const sender =
    pinnedAccountId === undefined
      ? await resolveSender(db, message.teamId, message.accountId)
      : await pinnedSender(db, pinnedAccountId);
  if (!sender) {
    await db
      .update(outboundMessages)
      .set({ status: "failed", lastError: "The email account of this message was deleted" })
      .where(thisAttempt("pending"));
    return;
  }
  const result = await handOff(db, { ...sender, fromName: message.fromName ?? sender.fromName }, async () => {
    const claimed = await db
      .update(outboundMessages)
      .set({ status: "sending", sentAt: sql`clock_timestamp()` })
      .where(thisAttempt("pending"));
    return claimed.rowCount ? { record: message, message: outgoing(message) } : null;
  });
  if (result.outcome === "nothing") return;
  if (result.outcome === "wait") {
    const { until, reason } = result;
    if (reason) logger.warn({ messageId, kind: message.kind, reason }, "email waits");
    await db.transaction(async (tx) => {
      if (reason) {
        await tx.update(outboundMessages).set({ lastError: reason }).where(thisAttempt("pending"));
      }
      await enqueue(tx, "email.send-outbound", payload, {
        runAt: until,
        maxAttempts: MAX_ATTEMPTS,
        jobKey: `outbound:${messageId}`,
      });
    });
    return;
  }

  const settle = async (status: "sent" | "failed" | "unknown" | "pending", reason: string | null) => {
    try {
      await db.transaction(async (tx) => {
        // Keep the erasure lock order (contact before outbox). If the sweep won, roll back the log too.
        const emailId =
          status !== "pending" && message.logToTimeline && !message.emailId
            ? await logOutbound(tx, message, sender, { status, error: reason })
            : message.emailId;
        const changed = await tx
          .update(outboundMessages)
          .set({
            status,
            sentAt: status === "sent" ? new Date() : null,
            attempts: message.attempts + 1,
            lastError: reason,
            emailId,
          })
          .where(thisAttempt("sending"));
        if (!changed.rowCount) tx.rollback();
      });
    } catch (error) {
      if (!(error instanceof TransactionRollbackError)) throw error;
    }
  };
  if (result.outcome === "sent") return settle("sent", null);
  const { outcome, reason, error } = result;
  logger.warn({ messageId, kind: message.kind, outcome, err: error }, "email not sent");
  // For these two the job is done: an error would run it again.
  if (outcome === "unknown") return settle("unknown", reason);
  if (outcome === "refused") return settle("failed", reason);
  const lastAttempt =
    helpers.job.attempts >= helpers.job.max_attempts || message.attempts + 1 >= MAX_ATTEMPTS;
  await settle(lastAttempt ? "failed" : "pending", reason);
  throw error;
}

function outgoing(message: OutboundMessage): OutgoingMessage {
  const headers: Record<string, string> = { ...message.headers };
  if (message.inReplyTo) {
    headers["In-Reply-To"] = message.inReplyTo;
    headers.References ??= message.inReplyTo;
  }
  return {
    to: [{ email: message.toEmail, name: message.toName }, ...message.toMore],
    cc: message.cc,
    replyTo: message.replyTo,
    subject: message.subject,
    html: message.bodyHtml,
    text: message.bodyText,
    headers,
    attachments: message.attachments,
    messageId: message.messageId ?? undefined,
  };
}

/** Settles messages whose worker stopped during the send. Does not wait for their locked jobs to run again. */
export async function recoverInterruptedOutbound(): Promise<void> {
  const interrupted = await getDb()
    .update(outboundMessages)
    .set({
      status: "unknown",
      lastError: INTERRUPTED,
      sentAt: null,
      attempts: sql`${outboundMessages.attempts} + 1`,
    })
    .where(
      and(
        eq(outboundMessages.status, "sending"),
        lt(outboundMessages.sentAt, sql`now() - ${INTERRUPTED_AFTER}`),
      ),
    )
    .returning({ messageId: outboundMessages.id, kind: outboundMessages.kind });
  for (const message of interrupted) logger.warn(message, "email interrupted, delivery unknown");
}
