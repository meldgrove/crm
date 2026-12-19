import { randomUUID } from "node:crypto";
import type { DbOrTx } from "../db/client";
import { outboundMessages, type EmailAddress } from "../db/schema";
import { enqueue } from "../jobs/queue";
import { config } from "../config";

export type QueuedMessage = {
  kind: string;
  to: { email: string; name?: string | null };
  /** More To recipients, after `to`. */
  toMore?: EmailAddress[];
  cc?: EmailAddress[];
  subject: string;
  html: string;
  text: string;
  teamId?: string | null;
  accountId?: string | null;
  contactId?: string | null;
  /**
   * Store the sent message in the email log (`emails`) and add an `email`
   * activity to `contactId` and every contact in `contactLinks`.
   */
  logToTimeline?: boolean;
  contactLinks?: { contactId: string; role: "to" | "cc" }[];
  /** The person who wrote it; the logged email belongs to them. */
  userId?: string | null;
  /** Overrides the account's From name. */
  fromName?: string | null;
  replyTo?: string | null;
  /** Message-ID this answers (In-Reply-To and References headers, and the thread). */
  inReplyTo?: string | null;
  templateId?: string | null;
  headers?: Record<string, string>;
  attachments?: { filename: string; contentType: string; content: string }[];
};

/** A Message-ID for a message sent from the CRM: `<uuid@app-host>`. The same `id` gives the same one. */
export function newMessageId(id: string = randomUUID()): string {
  return `<${id}@${new URL(config().APP_URL).hostname}>`;
}

/**
 * Queues a message (confirmation, invitation, password link, one-to-one
 * email) in the caller's transaction. The worker sends it with retries,
 * within the account's send rate. Returns the outbound message id.
 */
export async function queueMessage(db: DbOrTx, message: QueuedMessage): Promise<string> {
  if (message.kind === "meeting_invitation") throw new Error("Appointment delivery is disabled");
  const [row] = await db
    .insert(outboundMessages)
    .values({
      kind: message.kind,
      toEmail: message.to.email,
      toName: message.to.name ?? null,
      toMore: message.toMore ?? [],
      cc: message.cc ?? [],
      fromName: message.fromName ?? null,
      replyTo: message.replyTo ?? null,
      messageId: newMessageId(),
      inReplyTo: message.inReplyTo ?? null,
      subject: message.subject,
      bodyHtml: message.html,
      bodyText: message.text,
      teamId: message.teamId ?? null,
      accountId: message.accountId ?? null,
      contactId: message.contactId ?? null,
      logToTimeline: message.logToTimeline ?? false,
      contactLinks: message.contactLinks ?? [],
      userId: message.userId ?? null,
      templateId: message.templateId ?? null,
      headers: message.headers ?? {},
      attachments: message.attachments ?? [],
    })
    .returning({ id: outboundMessages.id });
  await enqueue(
    db,
    "email.send-outbound",
    // Deleting an account clears its outbox FK. Keep the test copy's choice through retries.
    {
      messageId: row!.id,
      pinnedAccountId: message.kind === "mailing_test" ? (message.accountId ?? null) : undefined,
    },
    { maxAttempts: 8, jobKey: `outbound:${row!.id}` },
  );
  return row!.id;
}
