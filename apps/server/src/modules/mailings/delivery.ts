import { and, eq, inArray, lt, sql, TransactionRollbackError } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import { getDb, type DbOrTx } from "../../db/client";
import { mailingRecipients, mailings } from "../../db/schema";
import { enqueue, releaseInterruptedJobs } from "../../jobs/queue";
import { getSettings } from "../../core/settings";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { systemPrincipal } from "../../auth/principal";
import { logger } from "../../logger";
import { recordEmail } from "../../email/log";
import { newMessageId } from "../../email/outbox";
import { suppressionReason } from "../../email/suppression";
import { handOff, INTERRUPTED, INTERRUPTED_AFTER } from "../../email/handoff";
import { isSwitchedOff, resolveSender, type Sender } from "../../email/transport";
import { notify } from "../../core/notify";
import { suppressionsOf } from "./audience";
import { toMailingDtos, type MailingRow } from "./dto";
import { buildMessage } from "./render";

/**
 * Delivery of a mailing: jobs of up to BATCH_SIZE recipients on one queue per
 * sending account (`mailings:<account>`), so a mailing goes out in order and
 * within the account's send rate.
 *
 * Never twice: `handOff` (email/handoff.ts) has each recipient claimed
 * (`pending → sending`) right before its message goes to the mail server. A
 * recipient a job finds still `sending` was interrupted (crash, restart) after
 * the claim: it becomes `unknown` and is never sent again automatically. When
 * no job comes by, because the crash left its job locked, a sweep does the
 * same and lets the job run again (`recoverInterruptedMailings`).
 *
 * Outcomes: `sent` (email log, `mailing` timeline entry, the recipient's
 * `email_id` for delivery events); `refused` → `failed`; `failed` → back to
 * `pending` and the job continues later with backoff (the failing recipient
 * last); `unknown` → the same without that recipient. After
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

/** Stores a sent message, unless the sweep settled the recipient in the meantime. */
async function recordSent(
  mailing: MailingRow,
  recipient: RecipientRow,
  sender: Sender,
  message: { logged: { subject: string; text: string; html: string }; messageId: string },
) {
  const actor = actorOfMailing(mailing);
  const store = async (tx: DbOrTx) => {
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
    const changed = await tx
      .update(mailingRecipients)
      .set({ status: "sent", sentAt: new Date(), emailId, lastError: null, updatedAt: new Date() })
      .where(and(eq(mailingRecipients.id, recipient.id), eq(mailingRecipients.status, "sending")));
    if (!changed.rowCount) throw new TransactionRollbackError();
    await tx
      .update(mailings)
      .set({ sentCount: sql`${mailings.sentCount} + 1` })
      .where(eq(mailings.id, mailing.id));
  };
  try {
    await getDb().transaction(store);
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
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
    const id = queue[index]!;
    const result = await handOff(db, sender, async () => {
      const recipient = await claim(db, mailingId, id);
      if (!recipient) return null;
      let message: ReturnType<typeof buildMessage>;
      try {
        message = buildMessage(mailing, recipient.mergeData, {
          organizationName: settings.organizationName,
          locale: settings.defaultLocale,
          trackingId: recipient.id,
          unsubscribe: { email: recipient.email, contactId: recipient.contactId },
        });
      } catch (error) {
        logger.error({ mailingId, recipientId: id, err: error }, "mailing message could not be built");
        await fail(db, mailingId, [id], "The message could not be built", "sending");
        return null;
      }
      // An opt-out can arrive while earlier recipients in this batch are being sent.
      const reason = await suppressionReason(db, recipient.email);
      if (reason) {
        await suppress(id, reason, "sending");
        return null;
      }
      // The same for every attempt, so a mail program recognizes a copy.
      const messageId = newMessageId(id);
      return {
        record: { recipient, logged: message.logged, messageId },
        message: {
          to: [{ email: recipient.email, name: recipient.mergeData["contact.name"] || null }],
          subject: message.subject,
          html: message.html,
          text: message.text,
          headers: message.headers,
          messageId,
        },
      };
    });
    if (result.outcome === "nothing") continue;
    if (result.outcome === "wait") {
      // Every other recipient of the batch would have to wait as well.
      if (result.reason) {
        await db
          .update(mailingRecipients)
          .set({ lastError: result.reason, updatedAt: new Date() })
          .where(and(eq(mailingRecipients.id, id), eq(mailingRecipients.status, "pending")));
      }
      await continueLater(queue.slice(index), payload.round, result.until);
      return;
    }
    const { recipient } = result.record;
    if (result.outcome === "sent") {
      await recordSent(mailing, recipient, sender, result.record);
      progressed = true;
      continue;
    }
    const { outcome, reason } = result;
    if (outcome === "refused" || (outcome === "failed" && recipient.attempts >= MAX_RECIPIENT_ATTEMPTS)) {
      await fail(db, mailingId, [id], reason, "sending");
      continue;
    }
    // Unknown: it may have arrived, never again. Otherwise later, after the others.
    await db
      .update(mailingRecipients)
      .set({
        status: outcome === "unknown" ? "unknown" : "pending",
        lastError: reason,
        updatedAt: new Date(),
      })
      .where(and(eq(mailingRecipients.id, id), eq(mailingRecipients.status, "sending")));
    const remaining = [...queue.slice(index + 1), ...(outcome === "unknown" ? [] : [id])];
    if (remaining.length === 0) break;
    // The mail server has a problem: the others wait too.
    const nextRound = progressed ? 1 : payload.round + 1;
    if (nextRound > MAX_ROUNDS) {
      const problem =
        outcome === "unknown"
          ? "The mail server kept losing the connection before it confirmed a message"
          : `The mail server kept refusing: ${reason}`;
      await fail(db, mailingId, remaining, problem, "pending");
      break;
    }
    logger.warn({ mailingId, recipientId: id, err: result.error }, "mailing send failed temporarily");
    await continueLater(remaining, nextRound, backoff(nextRound));
    return;
  }
  await completeIfDone(mailingId);
}

/**
 * Settles recipients whose worker stopped during the send (task
 * `mailings.recover-interrupted`), and lets their job run again at once for
 * the recipients that are left.
 */
export async function recoverInterruptedMailings(): Promise<void> {
  const interrupted = await getDb().transaction(async (tx) => {
    const rows = await tx
      .update(mailingRecipients)
      .set({ status: "unknown", lastError: INTERRUPTED, updatedAt: new Date() })
      .where(
        and(
          eq(mailingRecipients.status, "sending"),
          lt(mailingRecipients.updatedAt, sql`now() - ${INTERRUPTED_AFTER}`),
        ),
      )
      .returning({ mailingId: mailingRecipients.mailingId, recipientId: mailingRecipients.id });
    for (const { mailingId, recipientId } of rows) {
      await releaseInterruptedJobs(
        tx,
        "mailings.deliver",
        { mailingId, recipientIds: [recipientId] },
        INTERRUPTED_AFTER,
      );
    }
    return rows;
  });
  for (const row of interrupted) logger.warn(row, "mailing recipient interrupted, delivery unknown");
  for (const mailingId of new Set(interrupted.map((row) => row.mailingId))) await completeIfDone(mailingId);
}
