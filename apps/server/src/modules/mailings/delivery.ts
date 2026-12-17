import { and, eq, inArray, sql } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import { getDb, type DbOrTx } from "../../db/client";
import { mailingRecipients, mailings } from "../../db/schema";
import { enqueue } from "../../jobs/queue";
import { getSettings } from "../../core/settings";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { systemPrincipal } from "../../auth/principal";
import { logger } from "../../logger";
import { recordEmail } from "../../email/log";
import { newMessageId } from "../../email/outbox";
import { suppressionReason } from "../../email/suppression";
import { mailErrorMessage } from "../../email/errors";
import { reserveSendSlot, retryAt } from "../../email/throttle";
import {
  isSwitchedOff,
  resolveSender,
  sendMessage,
  SystemEmailUnreadableError,
  UnconfirmedDeliveryError,
  unreadableRetryAt,
  type Sender,
} from "../../email/transport";
import { notify } from "../../core/notify";
import { suppressionsOf } from "./audience";
import { toMailingDtos, type MailingRow } from "./dto";
import { buildMessage } from "./render";

/**
 * Delivery of a mailing: jobs of up to BATCH_SIZE recipients on one queue per
 * sending account (`mailings:<account>`), so a mailing goes out in order and
 * within the account's send rate.
 *
 * Never twice: a recipient is claimed (`pending → sending`) right before its
 * message is handed to the mail server, and marked `sent` right after. A
 * recipient a job finds still `sending` was interrupted (crash, restart) after
 * the claim: it becomes `unknown` and is never sent again automatically. The
 * same goes for a recipient whose message the mail server got but did not
 * confirm (connection lost or no answer after the body).
 *
 * Outcomes: accepted → `sent` (email log, `mailing` timeline entry, the
 * recipient's `email_id` for delivery events); a permanent refusal (5xx) →
 * `failed`; a temporary one (4xx, connection problems) → back to `pending`
 * and the job continues later with backoff (the failing recipient last, an
 * `unknown` one not at all). After
 * MAX_ROUNDS continuations without progress, the batch's remaining recipients
 * fail. When the mailing's account is switched off, its remaining recipients
 * fail at once: no other account takes over. When nothing is `pending` or `sending` any more, the mailing is
 * complete: `sent`, or `failed` when recipients were attempted and none was
 * sent; the `mailing.sent` webhook fires and the owner is notified.
 */
export const BATCH_SIZE = 50;
/** Continuations of a batch without any message sent before its recipients fail. */
export const MAX_ROUNDS = 6;
/** Tries of one recipient before it fails. */
export const MAX_RECIPIENT_ATTEMPTS = 6;

export const INTERRUPTED = "Sending was interrupted; it is unclear whether the message went out";

export type DeliveryPayload = { mailingId: string; recipientIds: string[]; batch: string; round: number };

export function queueFor(accountId: string | null): string {
  return `mailings:${accountId ?? "smtp"}`;
}

/** The sender of a started mailing, or why it has none: no other account takes over. */
export async function senderOf(
  db: DbOrTx,
  mailing: Pick<MailingRow, "teamId" | "accountId" | "accountChosen">,
): Promise<{ sender: Sender } | { problem: string }> {
  if (!mailing.accountId && mailing.accountChosen) {
    return { problem: "The email account of this mailing was deleted" };
  }
  const sender = await resolveSender(db, mailing.teamId, mailing.accountId);
  return isSwitchedOff(sender)
    ? { problem: "The email account of this mailing is switched off" }
    : { sender };
}

/** Queues delivery jobs for recipients (in this order), in the caller's transaction. */
export async function enqueueDelivery(
  db: DbOrTx,
  mailing: { id: string; accountId: string | null },
  recipientIds: string[],
  keyPrefix: string,
) {
  for (let start = 0, batch = 0; start < recipientIds.length; start += BATCH_SIZE, batch++) {
    const key = `${keyPrefix}${batch}`;
    await enqueue(
      db,
      "mailings.deliver",
      {
        mailingId: mailing.id,
        recipientIds: recipientIds.slice(start, start + BATCH_SIZE),
        batch: key,
        round: 1,
      },
      { queueName: queueFor(mailing.accountId), jobKey: `mailing:${mailing.id}:${key}`, maxAttempts: 10 },
    );
  }
}

/** SMTP refusals that won't change by trying again (5xx, bad addresses). Authentication problems are temporary: someone can fix the account. */
export function isPermanentFailure(error: unknown): boolean {
  const { code, responseCode } = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  if (code === "EAUTH") return false;
  if (typeof responseCode === "number") return responseCode >= 500 && responseCode < 600;
  return code === "EENVELOPE" || code === "EMESSAGE";
}

function backoff(round: number): Date {
  const minutes = Math.min(60, 2 ** Math.max(0, round - 2));
  return new Date(Date.now() + minutes * 60_000);
}

function actorOfMailing(mailing: MailingRow): Actor {
  if (mailing.sentByKind === "user" || mailing.sentByKind === "api_key") {
    return { kind: mailing.sentByKind, id: mailing.sentById, label: mailing.sentByLabel };
  }
  return { kind: "system", id: null, label: "Mailing" };
}

type RecipientRow = typeof mailingRecipients.$inferSelect;

async function claim(db: DbOrTx, mailingId: string, recipientId: string): Promise<RecipientRow | null> {
  const [row] = await db
    .update(mailingRecipients)
    .set({ status: "sending", attempts: sql`${mailingRecipients.attempts} + 1`, updatedAt: new Date() })
    .where(
      sql`${mailingRecipients.id} = (select r.id from ${mailingRecipients} r
        where r.id = ${recipientId} and r.mailing_id = ${mailingId} and r.status = 'pending'
        for update skip locked)`,
    )
    .returning();
  return row ?? null;
}

async function release(
  db: DbOrTx,
  recipient: RecipientRow,
  options: { countAttempt: boolean; error?: string },
) {
  await db
    .update(mailingRecipients)
    .set({
      status: "pending",
      ...(options.countAttempt ? {} : { attempts: sql`greatest(${mailingRecipients.attempts} - 1, 0)` }),
      ...(options.error !== undefined ? { lastError: options.error } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(mailingRecipients.id, recipient.id), eq(mailingRecipients.status, "sending")));
}

async function fail(
  db: DbOrTx,
  mailingId: string,
  recipientIds: string[],
  error: string,
  from: "sending" | "pending",
) {
  if (recipientIds.length === 0) return;
  const failed = await db
    .update(mailingRecipients)
    .set({ status: "failed", lastError: error.slice(0, 500), updatedAt: new Date() })
    .where(and(inArray(mailingRecipients.id, recipientIds), eq(mailingRecipients.status, from)))
    .returning({ id: mailingRecipients.id });
  if (failed.length > 0) {
    await db
      .update(mailings)
      .set({ failedCount: sql`${mailings.failedCount} + ${failed.length}` })
      .where(eq(mailings.id, mailingId));
  }
}

async function recordSent(
  mailing: MailingRow,
  recipient: RecipientRow,
  sender: Sender,
  message: { logged: { subject: string; text: string; html: string }; messageId: string },
) {
  const actor = actorOfMailing(mailing);
  await getDb().transaction(async (tx) => {
    const emailId = await recordEmail(tx, {
      direction: "outbound",
      origin: "mailing",
      status: "sent",
      messageId: message.messageId,
      from: { email: sender.fromEmail, name: sender.fromName },
      to: [{ email: recipient.email, name: recipient.mergeData["contact.name"] || null }],
      subject: message.logged.subject,
      bodyText: message.logged.text,
      bodyHtml: message.logged.html,
      userId: mailing.sentByKind === "user" ? mailing.sentById : null,
      accountId: sender.account?.id ?? null,
      teamId: sender.account?.teamId ?? mailing.teamId,
      templateId: mailing.templateId,
      contacts: recipient.contactId ? [{ contactId: recipient.contactId, role: "to" }] : [],
      actor,
      // The `mailing` entry below is the timeline entry of this message.
      timeline: false,
    });
    if (recipient.contactId) {
      await addActivity(tx, {
        entityType: "contact",
        entityId: recipient.contactId,
        type: "mailing",
        title: mailing.name,
        metadata: { mailingId: mailing.id, emailId, subject: message.logged.subject, status: "sent" },
        related: { type: "email", id: emailId },
        actor,
      });
    }
    await tx
      .update(mailingRecipients)
      .set({ status: "sent", sentAt: new Date(), emailId, lastError: null, updatedAt: new Date() })
      .where(eq(mailingRecipients.id, recipient.id));
    await tx
      .update(mailings)
      .set({ sentCount: sql`${mailings.sentCount} + 1` })
      .where(eq(mailings.id, mailing.id));
  });
}

/**
 * Completes a mailing when no recipient is `pending` or `sending`: final
 * counters, status, webhook and notification. Idempotent; runs in its own
 * transaction unless given one.
 */
export async function completeIfDone(mailingId: string, db?: DbOrTx): Promise<boolean> {
  const run = async (tx: DbOrTx) => {
    const [mailing] = await tx.select().from(mailings).where(eq(mailings.id, mailingId)).for("update");
    if (!mailing || mailing.status !== "sending") return false;
    const [open] = await tx
      .select({ id: mailingRecipients.id })
      .from(mailingRecipients)
      .where(
        and(
          eq(mailingRecipients.mailingId, mailingId),
          inArray(mailingRecipients.status, ["pending", "sending"]),
        ),
      )
      .limit(1);
    if (open) return false;
    const rows = await tx
      .select({ status: mailingRecipients.status, count: sql<number>`count(*)::int` })
      .from(mailingRecipients)
      .where(eq(mailingRecipients.mailingId, mailingId))
      .groupBy(mailingRecipients.status);
    const count = (status: string) => Number(rows.find((row) => row.status === status)?.count ?? 0);
    const sent = count("sent") + count("bounced");
    const failed = count("failed") + count("unknown");
    const status = sent === 0 && failed > 0 ? "failed" : "sent";
    const unclear = count("unknown") > 0;
    const [done] = await tx
      .update(mailings)
      .set({
        status,
        completedAt: new Date(),
        recipientCount: rows.reduce((sum, row) => sum + Number(row.count), 0),
        sentCount: sent,
        failedCount: count("failed"),
        suppressedCount: count("suppressed"),
        bouncedCount: count("bounced"),
        lastError:
          status === "failed"
            ? (mailing.lastError ??
              (unclear ? "It is unclear whether any message went out" : "No message could be sent"))
            : mailing.lastError,
        updatedAt: new Date(),
      })
      .where(eq(mailings.id, mailingId))
      .returning();
    const context = { db: getDb(), principal: systemPrincipal("Mailings") };
    const [dto] = await toMailingDtos(context, [done!], {}, tx);
    await emitEvent(tx, "mailing.sent", dto as unknown as Record<string, unknown>);
    const people = new Set<string>();
    if (done!.ownerId) people.add(done!.ownerId);
    if (done!.sentByKind === "user" && done!.sentById) people.add(done!.sentById);
    for (const userId of people) {
      await notify(tx, {
        userId,
        type: status === "sent" ? "mailing_sent" : "mailing_failed",
        title: done!.name,
        body:
          status === "sent"
            ? `Sent to ${sent} of ${dto!.counts.recipients} recipients.`
            : unclear
              ? "It is unclear whether any message of this mailing went out."
              : "No message of this mailing could be sent.",
        entity: { type: "mailing", id: mailingId },
      });
    }
    return true;
  };
  return db ? run(db) : getDb().transaction(run);
}

/** Marks a mailing that can't start as failed and tells the people concerned. */
export async function failMailing(db: DbOrTx, mailing: MailingRow, reason: string) {
  await db
    .update(mailings)
    .set({
      status: "failed",
      lastError: reason.slice(0, 500),
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(mailings.id, mailing.id));
  const people = new Set<string>();
  if (mailing.ownerId) people.add(mailing.ownerId);
  if (mailing.sentByKind === "user" && mailing.sentById) people.add(mailing.sentById);
  for (const userId of people) {
    await notify(db, {
      userId,
      type: "mailing_failed",
      title: mailing.name,
      body: reason,
      entity: { type: "mailing", id: mailing.id },
    });
  }
}

/** One delivery job (task `mailings.deliver`). */
export async function deliverBatch(payload: DeliveryPayload): Promise<void> {
  const db = getDb();
  const { mailingId } = payload;
  const [mailing] = await db.select().from(mailings).where(eq(mailings.id, mailingId));
  if (!mailing) return;
  const ids = [...new Set(payload.recipientIds)];

  // Recipients left `sending` by an interrupted run of this batch (jobs of one
  // account run one at a time): never send them again automatically.
  const interrupted = await db
    .update(mailingRecipients)
    .set({ status: "unknown", lastError: INTERRUPTED, updatedAt: new Date() })
    .where(
      and(
        eq(mailingRecipients.mailingId, mailingId),
        inArray(mailingRecipients.id, ids),
        eq(mailingRecipients.status, "sending"),
      ),
    )
    .returning({ id: mailingRecipients.id });
  if (interrupted.length > 0)
    logger.warn({ mailingId, count: interrupted.length }, "mailing recipients interrupted");
  // Cancelled: its pending recipients were cancelled already.
  if (mailing.status !== "sending") return;

  // Addresses that opted out since the mailing started.
  const pendingRows = await db
    .select({ id: mailingRecipients.id, email: mailingRecipients.email })
    .from(mailingRecipients)
    .where(
      and(
        eq(mailingRecipients.mailingId, mailingId),
        inArray(mailingRecipients.id, ids),
        eq(mailingRecipients.status, "pending"),
      ),
    );
  const suppressed = await suppressionsOf(
    db,
    pendingRows.map((row) => row.email),
  );
  const suppress = async (id: string, reason: string, from: "pending" | "sending") => {
    await db.transaction(async (tx) => {
      const changed = await tx
        .update(mailingRecipients)
        .set({
          status: "suppressed",
          lastError: reason,
          // A claim counts an attempt, but no message was handed off.
          ...(from === "sending" ? { attempts: sql`${mailingRecipients.attempts} - 1` } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(mailingRecipients.id, id), eq(mailingRecipients.status, from)));
      if (changed.rowCount) {
        await tx
          .update(mailings)
          .set({ suppressedCount: sql`${mailings.suppressedCount} + 1` })
          .where(eq(mailings.id, mailingId));
      }
    });
  };
  for (const row of pendingRows) {
    const reason = suppressed.get(row.email.toLowerCase());
    if (reason) await suppress(row.id, reason, "pending");
  }
  const pendingIds = new Set(
    pendingRows.filter((row) => !suppressed.has(row.email.toLowerCase())).map((row) => row.id),
  );
  const queue = ids.filter((id) => pendingIds.has(id));

  /** Fails recipients that can't be sent to without the mailing's account. */
  const stop = async (recipientIds: string[], problem: string) => {
    logger.warn({ mailingId, accountId: mailing.accountId }, "mailing stopped: its account is not usable");
    await fail(db, mailingId, recipientIds, problem, "pending");
    await db.update(mailings).set({ lastError: problem }).where(eq(mailings.id, mailingId));
    await completeIfDone(mailingId);
  };
  const found = await senderOf(db, mailing);
  if ("problem" in found) return stop(queue, found.problem);
  const { sender } = found;
  const settings = await getSettings(db);
  const continueLater = async (remaining: string[], round: number, runAt: Date) => {
    await enqueue(
      db,
      "mailings.deliver",
      { mailingId, recipientIds: remaining, batch: payload.batch, round },
      {
        queueName: queueFor(mailing.accountId),
        jobKey: `mailing:${mailingId}:${payload.batch}`,
        maxAttempts: 10,
        runAt,
      },
    );
  };

  let progressed = false;
  for (let index = 0; index < queue.length; index++) {
    // Cancelled, or its account switched off meanwhile? Stop early.
    if (index > 0 && index % 10 === 0) {
      const [current] = await db.select().from(mailings).where(eq(mailings.id, mailingId));
      if (current?.status !== "sending") return;
      const still = await senderOf(db, current);
      if ("problem" in still) return stop(queue.slice(index), still.problem);
    }
    const recipient = await claim(db, mailingId, queue[index]!);
    if (!recipient) continue;
    if (sender.account) {
      const slot = await reserveSendSlot(db, sender.account);
      if (!slot.allowed) {
        await release(db, recipient, { countAttempt: false });
        await continueLater(queue.slice(index), payload.round, retryAt(slot.retryAfterSeconds));
        return;
      }
    }
    let message: ReturnType<typeof buildMessage>;
    try {
      message = buildMessage(mailing, recipient.mergeData, {
        organizationName: settings.organizationName,
        locale: settings.defaultLocale,
        trackingId: recipient.id,
        unsubscribe: { email: recipient.email, contactId: recipient.contactId },
      });
    } catch (error) {
      logger.error(
        { mailingId, recipientId: recipient.id, err: error },
        "mailing message could not be built",
      );
      await fail(db, mailingId, [recipient.id], "The message could not be built", "sending");
      continue;
    }
    // An opt-out can arrive while earlier recipients in this batch are being sent.
    const reason = await suppressionReason(db, recipient.email);
    if (reason) {
      await suppress(recipient.id, reason, "sending");
      continue;
    }
    // The same for every attempt, so a mail program recognizes a copy.
    const messageId = newMessageId(recipient.id);
    try {
      await sendMessage(sender, {
        to: [{ email: recipient.email, name: recipient.mergeData["contact.name"] || null }],
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
        messageId,
      });
    } catch (error) {
      const reason = mailErrorMessage(error, "Sending failed");
      if (error instanceof SystemEmailUnreadableError) {
        // Every other recipient of the batch would meet the same error: wait.
        await release(db, recipient, { countAttempt: false, error: reason });
        await continueLater(queue.slice(index), payload.round, unreadableRetryAt());
        return;
      }
      const unconfirmed = error instanceof UnconfirmedDeliveryError;
      if (!unconfirmed && (isPermanentFailure(error) || recipient.attempts >= MAX_RECIPIENT_ATTEMPTS)) {
        await fail(db, mailingId, [recipient.id], reason, "sending");
        continue;
      }
      const remaining = queue.slice(index + 1);
      let problem = `The mail server kept refusing: ${reason}`;
      if (unconfirmed) {
        // It may have arrived: never again. The others wait, as the mail server has a problem.
        await db
          .update(mailingRecipients)
          .set({ status: "unknown", lastError: reason, updatedAt: new Date() })
          .where(and(eq(mailingRecipients.id, recipient.id), eq(mailingRecipients.status, "sending")));
        if (remaining.length === 0) break;
        problem = "The mail server kept losing the connection before it confirmed a message";
      } else {
        // Temporary: try again later, this recipient after the others.
        await release(db, recipient, { countAttempt: true, error: reason });
        remaining.push(recipient.id);
      }
      const nextRound = progressed ? 1 : payload.round + 1;
      if (nextRound > MAX_ROUNDS) {
        await fail(db, mailingId, remaining, problem, "pending");
        break;
      }
      logger.warn({ mailingId, recipientId: recipient.id, err: error }, "mailing send failed temporarily");
      await continueLater(remaining, nextRound, backoff(nextRound));
      return;
    }
    await recordSent(mailing, recipient, sender, { logged: message.logged, messageId });
    progressed = true;
  }
  await completeIfDone(mailingId);
}
