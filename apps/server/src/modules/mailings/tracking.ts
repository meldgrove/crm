import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "../../db/client";
import { emails, mailingRecipients, mailings } from "../../db/schema";
import { getSettings } from "../../core/settings";
import { buildMessage, trackableLinks } from "./render";

/**
 * Opens and clicks of mailing recipients (`/public/t/o/<token>`,
 * `/public/t/c/<token>`). The first open and the first click of a recipient
 * set its time and count once on the mailing (unique opens and clicks); a
 * click also counts as an open. Mailings without tracking and deleted ones
 * record nothing, but their links keep working.
 */

type Recipient = { id: string; mailingId: string; emailId: string | null };

async function loadRecipient(db: DbOrTx, recipientId: string) {
  const [row] = await db
    .select({
      recipient: mailingRecipients,
      mailing: {
        id: mailings.id,
        subject: mailings.subject,
        bodyHtml: mailings.bodyHtml,
        trackOpens: mailings.trackOpens,
        trackClicks: mailings.trackClicks,
        deletedAt: mailings.deletedAt,
      },
    })
    .from(mailingRecipients)
    .innerJoin(mailings, eq(mailings.id, mailingRecipients.mailingId))
    .where(eq(mailingRecipients.id, recipientId));
  return row ?? null;
}

async function markOpened(db: DbOrTx, recipient: Recipient, at: Date) {
  const [opened] = await db
    .update(mailingRecipients)
    .set({ openedAt: at, updatedAt: new Date() })
    .where(and(eq(mailingRecipients.id, recipient.id), isNull(mailingRecipients.openedAt)))
    .returning({ id: mailingRecipients.id });
  if (!opened) return;
  await db
    .update(mailings)
    .set({ openedCount: sql`${mailings.openedCount} + 1` })
    .where(eq(mailings.id, recipient.mailingId));
  if (recipient.emailId) {
    await db
      .update(emails)
      .set({ openedAt: sql`coalesce(${emails.openedAt}, ${at})` })
      .where(eq(emails.id, recipient.emailId));
  }
}

/** Records an open of a recipient (once). Unknown recipients and untracked mailings are ignored. */
export async function recordOpen(db: DbOrTx, recipientId: string, at = new Date()): Promise<void> {
  const row = await loadRecipient(db, recipientId);
  if (!row || row.mailing.deletedAt || !row.mailing.trackOpens) return;
  await db.transaction((tx) => markOpened(tx, row.recipient, at));
}

/**
 * The address behind a click link (the link at that position in the
 * recipient's own message), recording the click when the mailing tracks
 * clicks. Null for an unknown recipient or position.
 */
export async function resolveClick(
  db: DbOrTx,
  recipientId: string,
  index: number,
  at = new Date(),
): Promise<string | null> {
  const row = await loadRecipient(db, recipientId);
  if (!row) return null;
  const settings = await getSettings(db);
  const message = buildMessage(
    { ...row.mailing, trackOpens: false, trackClicks: false },
    row.recipient.mergeData,
    {
      organizationName: settings.organizationName,
      locale: settings.defaultLocale,
      unsubscribe: { email: row.recipient.email, contactId: row.recipient.contactId },
    },
  );
  const url = trackableLinks(message.html)[index];
  if (!url) return null;
  if (row.mailing.trackClicks && !row.mailing.deletedAt) {
    await db.transaction(async (tx) => {
      const [clicked] = await tx
        .update(mailingRecipients)
        .set({ clickedAt: at, updatedAt: new Date() })
        .where(and(eq(mailingRecipients.id, recipientId), isNull(mailingRecipients.clickedAt)))
        .returning({ id: mailingRecipients.id });
      if (clicked) {
        await tx
          .update(mailings)
          .set({ clickedCount: sql`${mailings.clickedCount} + 1` })
          .where(eq(mailings.id, row.recipient.mailingId));
        if (row.recipient.emailId) {
          await tx
            .update(emails)
            .set({ clickedAt: sql`coalesce(${emails.clickedAt}, ${at})` })
            .where(eq(emails.id, row.recipient.emailId));
        }
      }
      // A click means the message was opened (images may be blocked).
      if (row.mailing.trackOpens) await markOpened(tx, row.recipient, at);
    });
  }
  return url;
}
