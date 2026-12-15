import { eq } from "drizzle-orm";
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
  // Refuse a stale, directly retried or partially restored calendar job.
  if (!message || message.status === "sent" || message.kind === "meeting_invitation") return;
  // Given up already: a job rescheduled for the send rate starts its own attempt count.
  if (message.status === "failed" || message.status === "unknown") return;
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
        await tx
          .update(outboundMessages)
          .set({ lastError: error.message })
          .where(eq(outboundMessages.id, messageId));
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
    await db.transaction(async (tx) => {
      const emailId =
        lastAttempt && message.logToTimeline && !message.emailId
          ? await logOutbound(tx, message, sender, { status: finalStatus, error: reason })
          : message.emailId;
      await tx
        .update(outboundMessages)
        .set({
          status: lastAttempt ? finalStatus : "pending",
          attempts: message.attempts + 1,
          lastError: reason,
          emailId,
        })
        .where(eq(outboundMessages.id, messageId));
    });
    logger.warn(
      { messageId, kind: message.kind, err: error },
      unconfirmed ? "email not confirmed by the mail server" : "email failed",
    );
    // The job is done: an error would run it again.
    if (unconfirmed) return;
    throw error;
  }
  await db.transaction(async (tx) => {
    const emailId =
      message.logToTimeline && !message.emailId
        ? await logOutbound(tx, message, sender, { status: "sent" })
        : message.emailId;
    await tx
      .update(outboundMessages)
      .set({ status: "sent", sentAt: new Date(), attempts: message.attempts + 1, lastError: null, emailId })
      .where(eq(outboundMessages.id, messageId));
  });
}
