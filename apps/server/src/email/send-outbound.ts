import { and, eq, lt, sql, TransactionRollbackError } from "drizzle-orm";
import type { JobHelpers } from "graphile-worker";
import type { Actor } from "@crm/shared/attribution";
import { getDb, type DbOrTx } from "../db/client";
import { outboundMessages, users } from "../db/schema";
import { enqueue } from "../jobs/queue";
import { logger } from "../logger";
import {
  isSwitchedOff,
  resolveSender,
  sendMessage,
  SystemEmailUnreadableError,
  UnconfirmedDeliveryError,
  unreadableRetryAt,
  type Sender,
} from "./transport";
import { reserveSendSlot, retryAt } from "./throttle";
import { recordEmail } from "./log";
import { mailErrorMessage } from "./errors";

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
  const links = [
    ...(message.contactId ? [{ contactId: message.contactId, role: "to" as const }] : []),
    ...message.contactLinks,
  ];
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
    contacts: links,
    actor: await actorFor(db, message.userId),
  });
}

/** Attempts to send one message before it fails, counted across rescheduled jobs. */
const MAX_ATTEMPTS = 8;

/**
 * Sends one queued message (task `email.send-outbound`). Within the account's
 * send rate; when the rate is used up the job is rescheduled, not failed.
 * While its account is switched off, a message is tried again like after any
 * other failure, but never goes out through another account.
 * Messages with `logToTimeline` are stored in the email log when sent, or
 * when the last attempt failed. A message the mail server got but did not
 * confirm becomes `unknown`: it may have arrived, so it is not sent again.
 */
export async function sendOutbound(messageId: string, helpers: Pick<JobHelpers, "job">): Promise<void> {
  const db = getDb();
  const [message] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, messageId));
  // A retried job must never repeat an interrupted handoff or a calendar send.
  if (!message || message.status !== "pending" || message.kind === "meeting_invitation") return;
  const sender = await resolveSender(db, message.teamId, message.accountId);
  const switchedOff = isSwitchedOff(sender);
  if (sender.account && !switchedOff) {
    const slot = await reserveSendSlot(db, sender.account);
    if (!slot.allowed) {
      await enqueue(
        db,
        "email.send-outbound",
        { messageId },
        {
          runAt: retryAt(slot.retryAfterSeconds),
          maxAttempts: MAX_ATTEMPTS,
          jobKey: `outbound:${messageId}`,
        },
      );
      return;
    }
  }
  const headers: Record<string, string> = { ...message.headers };
  if (message.inReplyTo) {
    headers["In-Reply-To"] = message.inReplyTo;
    headers.References ??= message.inReplyTo;
  }
  const sameAttempt = and(
    eq(outboundMessages.id, messageId),
    eq(outboundMessages.attempts, message.attempts),
  );
  if (!switchedOff) {
    // Commit the claim before SMTP. Even a crash after acceptance leaves a non-retryable row.
    const claimed = await db
      .update(outboundMessages)
      .set({ status: "sending", sentAt: sql`clock_timestamp()` })
      .where(and(sameAttempt, eq(outboundMessages.status, "pending")));
    if (!claimed.rowCount) return;
  }
  // The sweep or another worker may have settled this attempt in the meantime.
  const current = and(sameAttempt, eq(outboundMessages.status, switchedOff ? "pending" : "sending"));
  const finish = async (status: "sent" | "failed" | "unknown" | "pending", reason: string | null) => {
    try {
      await db.transaction(async (tx) => {
        // Keep the erasure lock order (contact before outbox). If recovery won, roll back the log too.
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
          .where(current);
        if (!changed.rowCount) tx.rollback();
      });
    } catch (error) {
      if (!(error instanceof TransactionRollbackError)) throw error;
    }
  };
  try {
    if (switchedOff) throw new Error("The email account of this message is switched off");
    await sendMessage(
      { ...sender, fromName: message.fromName ?? sender.fromName },
      {
        to: [{ email: message.toEmail, name: message.toName }, ...message.toMore],
        cc: message.cc,
        replyTo: message.replyTo,
        subject: message.subject,
        html: message.bodyHtml,
        text: message.bodyText,
        headers,
        attachments: message.attachments,
        messageId: message.messageId ?? undefined,
      },
    );
  } catch (error) {
    if (error instanceof SystemEmailUnreadableError) {
      logger.warn({ messageId, kind: message.kind }, "email waits: the system email can't be read");
      await db.transaction(async (tx) => {
        const reset = await tx
          .update(outboundMessages)
          .set({ status: "pending", sentAt: null, lastError: error.message })
          .where(current);
        if (!reset.rowCount) return;
        await enqueue(
          tx,
          "email.send-outbound",
          { messageId },
          { runAt: unreadableRetryAt(), maxAttempts: MAX_ATTEMPTS, jobKey: `outbound:${messageId}` },
        );
      });
      return;
    }
    const unconfirmed = error instanceof UnconfirmedDeliveryError;
    const lastAttempt =
      unconfirmed || helpers.job.attempts >= helpers.job.max_attempts || message.attempts + 1 >= MAX_ATTEMPTS;
    const finalStatus = unconfirmed ? "unknown" : "failed";
    const reason = mailErrorMessage(error, "Sending failed");
    await finish(lastAttempt ? finalStatus : "pending", reason);
    logger.warn(
      { messageId, kind: message.kind, err: error },
      unconfirmed ? "email not confirmed by the mail server" : "email failed",
    );
    // The job is done: an error would run it again.
    if (unconfirmed) return;
    throw error;
  }
  await finish("sent", null);
}

/** Allow well beyond the SMTP socket timeout (10 minutes), but do not wait for a locked job to retry. */
export async function recoverInterruptedOutbound(): Promise<void> {
  const interrupted = await getDb()
    .update(outboundMessages)
    .set({
      status: "unknown",
      lastError: "Sending was interrupted. It is unclear whether the message went out.",
      sentAt: null,
      attempts: sql`${outboundMessages.attempts} + 1`,
    })
    .where(
      and(
        eq(outboundMessages.status, "sending"),
        lt(outboundMessages.sentAt, sql`now() - interval '30 minutes'`),
      ),
    )
    .returning({ messageId: outboundMessages.id, kind: outboundMessages.kind });
  for (const message of interrupted) logger.warn(message, "email interrupted, delivery unknown");
}
