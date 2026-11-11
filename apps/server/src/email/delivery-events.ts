import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { DeliveryEvent } from "@crm/shared/api/email";
import type { DbOrTx } from "../db/client";
import { emails, mailingRecipients, mailings } from "../db/schema";
import { normalizeMessageId } from "./log";
import { suppress } from "./suppression";

/**
 * Delivery events reported by the mail server or relay of an account
 * (`POST /email-events/{accountId}`):
 *
 * - `bounce` (hard, the default) suppresses the address (`bounced`), a
 *   `complaint` suppresses it (`complained`); a soft bounce only marks the message.
 * - With a `messageId`, the matching sent message of that account moves on
 *   (`delivered`, `bounced`, `complained`; opens and clicks are timestamps),
 *   and so does its mailing recipient, with the mailing's counters.
 *
 * Idempotent: repeated events change nothing. A status never moves back
 * (a bounced message stays bounced when a late `delivered` arrives).
 */
const FINAL = ["bounced", "complained", "failed"];

export async function applyDeliveryEvents(
  db: DbOrTx,
  accountId: string,
  events: DeliveryEvent[],
): Promise<{ applied: number; ignored: number }> {
  let applied = 0;
  for (const event of events) {
    const changed = await db.transaction((tx) => applyOne(tx, accountId, event));
    if (changed) applied++;
  }
  return { applied, ignored: events.length - applied };
}

async function applyOne(db: DbOrTx, accountId: string, event: DeliveryEvent): Promise<boolean> {
  const at = event.occurredAt ? new Date(event.occurredAt) : new Date();
  const email = event.email.trim().toLowerCase();
  let changed = false;
  const hardBounce = event.type === "bounce" && event.bounceType !== "soft";
  if (hardBounce || event.type === "complaint") {
    await suppress(db, {
      email,
      reason: hardBounce ? "bounced" : "complained",
      source: "delivery_event",
      at,
    });
    changed = true;
  }
  const messageId = normalizeMessageId(event.messageId);
  if (!messageId) return changed;
  const matches = await db
    .select({ id: emails.id, status: emails.status })
    .from(emails)
    .where(
      and(
        eq(emails.messageId, messageId),
        eq(emails.direction, "outbound"),
        or(eq(emails.accountId, accountId), isNull(emails.accountId)),
      ),
    )
    .for("update");
  for (const message of matches) {
    changed = true;
    switch (event.type) {
      case "delivered":
        if (!FINAL.includes(message.status) && message.status !== "delivered") {
          await db
            .update(emails)
            .set({ status: "delivered", deliveredAt: sql`coalesce(${emails.deliveredAt}, ${at})` })
            .where(eq(emails.id, message.id));
        }
        break;
      case "bounce":
        if (message.status !== "complained") {
          await db
            .update(emails)
            .set({ status: "bounced", bouncedAt: sql`coalesce(${emails.bouncedAt}, ${at})` })
            .where(eq(emails.id, message.id));
        }
        await markRecipients(db, message.id, "bounced", at);
        break;
      case "complaint":
        await db.update(emails).set({ status: "complained" }).where(eq(emails.id, message.id));
        break;
      case "open":
      case "click":
        await db
          .update(emails)
          .set({
            openedAt: sql`coalesce(${emails.openedAt}, ${at})`,
            ...(event.type === "click" ? { clickedAt: sql`coalesce(${emails.clickedAt}, ${at})` } : {}),
            ...(message.status === "sent"
              ? { status: "delivered" as const, deliveredAt: sql`coalesce(${emails.deliveredAt}, ${at})` }
              : {}),
          })
          .where(eq(emails.id, message.id));
        await markRecipients(db, message.id, "opened", at);
        if (event.type === "click") await markRecipients(db, message.id, "clicked", at);
        break;
    }
  }
  return changed;
}

/** Moves the mailing recipient of a message on and counts the change on its mailing (once). */
async function markRecipients(
  db: DbOrTx,
  emailId: string,
  change: "bounced" | "opened" | "clicked",
  at: Date,
) {
  const column = {
    bounced: mailingRecipients.bouncedAt,
    opened: mailingRecipients.openedAt,
    clicked: mailingRecipients.clickedAt,
  }[change];
  const updated = await db
    .update(mailingRecipients)
    .set({
      ...(change === "bounced"
        ? { status: "bounced" as const, bouncedAt: at }
        : change === "opened"
          ? { openedAt: at }
          : { clickedAt: at }),
      updatedAt: new Date(),
    })
    .where(and(eq(mailingRecipients.emailId, emailId), isNull(column)))
    .returning({ mailingId: mailingRecipients.mailingId });
  const mailingIds = [...new Set(updated.map((row) => row.mailingId))];
  if (mailingIds.length === 0) return;
  const counter = {
    bounced: mailings.bouncedCount,
    opened: mailings.openedCount,
    clicked: mailings.clickedCount,
  }[change];
  const key = { bounced: "bouncedCount", opened: "openedCount", clicked: "clickedCount" }[change];
  await db
    .update(mailings)
    .set({ [key]: sql`${counter} + 1` })
    .where(inArray(mailings.id, mailingIds));
}
