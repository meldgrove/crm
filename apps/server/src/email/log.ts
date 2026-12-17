import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import type { DbOrTx } from "../db/client";
import { contacts, emailContacts, emailThreads, emails, type EmailAddress } from "../db/schema";
import { addActivity } from "../core/activities";

/**
 * The email log: one `emails` row per message, grouped in threads, linked to
 * contacts (`email_contacts`) and shown on their timelines (`email`
 * activities). Sending (outbox), logged mail and mailings all record through
 * `recordEmail`.
 */
export const SUBJECT_MAX = 998;
export const TEXT_MAX = 100_000;
export const HTML_MAX = 300_000;

const REPLY_PREFIX = /^\s*((re|aw|antw|sv|vs|ref|rif|odp|fwd?|wg|tr|enc)(\s*\[\d+\])?\s*[:：]\s*)+/i;
const ANSWER_PREFIX = /^\s*(re|aw|antw|sv|vs|ref|rif|odp)(\s*\[\d+\])?\s*[:：]/i;

/** Subject without reply/forward prefixes, lowercase, single spaces: compares threads. */
export function normalizeSubject(subject: string | null | undefined): string {
  return (subject ?? "").replace(REPLY_PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 300);
}

/** True for `Re: …` (and its translations): an answer to an earlier message. */
export function isReplySubject(subject: string | null | undefined): boolean {
  return ANSWER_PREFIX.test(subject ?? "");
}

/**
 * A Message-ID in its `<id@host>` form, or null. Reads headers of any length
 * from outside, so it takes linear time: the brackets go in loops, and an
 * expression only sees an id of normal length.
 */
export function normalizeMessageId(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed[start] === "<") start++;
  while (end > start && trimmed[end - 1] === ">") end--;
  if (start === end || end - start > 990) return null;
  const id = trimmed.slice(start, end);
  // PostgreSQL stores no NUL characters.
  return /[\s<>]/.test(id) || id.includes("\u0000") ? null : `<${id}>`;
}

/**
 * The first characters of a text body, on one line. A cut through the middle
 * of an emoji is repaired: timeline entries are JSON, which refuses half of one.
 */
export function snippetOf(text: string | null | undefined, length = 200): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return (flat.length > length ? `${flat.slice(0, length - 1)}…` : flat).toWellFormed();
}

/**
 * Text or HTML with every unsubscribe link made inert, for the email log:
 * everyone who can read the contact sees it, and a working link would let
 * them unsubscribe the recipient.
 */
function withoutUnsubscribeTokens(content: string): string {
  return content.replace(/(\/public\/unsubscribe\?token=)[\w.%-]+/g, "$1test");
}

/**
 * The thread a message belongs to: the thread of a message it answers
 * (In-Reply-To, References), else, for a `Re:` subject, a recent thread with
 * the same subject that involves one of the same contacts. Null: start one.
 */
export async function findThread(
  db: DbOrTx,
  input: { replyTo: string[]; subject: string | null; contactIds: string[]; at: Date },
): Promise<string | null> {
  const ids = [...new Set(input.replyTo.map(normalizeMessageId).filter((id): id is string => id !== null))];
  if (ids.length > 0) {
    const [parent] = await db
      .select({ threadId: emails.threadId })
      .from(emails)
      .where(and(inArray(emails.messageId, ids), sql`${emails.threadId} is not null`))
      .orderBy(desc(emails.occurredAt))
      .limit(1);
    if (parent?.threadId) return parent.threadId;
  }
  const normalized = normalizeSubject(input.subject);
  if (!normalized || !isReplySubject(input.subject) || input.contactIds.length === 0) return null;
  const since = new Date(input.at.getTime() - 90 * 86_400_000);
  const [match] = await db
    .select({ id: emailThreads.id })
    .from(emailThreads)
    .where(
      and(
        eq(emailThreads.normalizedSubject, normalized),
        gte(emailThreads.lastMessageAt, since),
        sql`exists (select 1 from ${emails} e join ${emailContacts} ec on ec.email_id = e.id
          where e.thread_id = ${emailThreads.id} and ec.contact_id = any(${`{${input.contactIds.join(",")}}`}::uuid[]))`,
      ),
    )
    .orderBy(desc(emailThreads.lastMessageAt))
    .limit(1);
  return match?.id ?? null;
}

export type EmailRecord = {
  direction: "outbound" | "inbound";
  origin: "sent" | "logged" | "mailing";
  status: (typeof emails.$inferInsert)["status"];
  messageId?: string | null;
  inReplyTo?: string | null;
  /** Message-IDs of the References header, for threading. */
  references?: string[];
  from: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  subject: string | null;
  bodyText: string | null;
  /** Already sanitized HTML. */
  bodyHtml: string | null;
  occurredAt?: Date;
  userId?: string | null;
  accountId?: string | null;
  teamId?: string | null;
  templateId?: string | null;
  error?: string | null;
  /** Contacts to link, first role wins for a contact listed twice. */
  contacts: { contactId: string; role: "from" | "to" | "cc" }[];
  /** Who the timeline entries name (the user who sent or received it, else the system). */
  actor: Actor;
  /** Add `email` activities to the linked contacts (default true). */
  timeline?: boolean;
};

/** Stores one message with its thread, contact links and timeline entries. Returns its id. */
export async function recordEmail(db: DbOrTx, record: EmailRecord): Promise<string> {
  const occurredAt = record.occurredAt ?? new Date();
  const links = new Map<string, "from" | "to" | "cc">();
  for (const link of record.contacts) if (!links.has(link.contactId)) links.set(link.contactId, link.role);
  const subject = record.subject?.slice(0, SUBJECT_MAX) ?? null;
  const messageId = normalizeMessageId(record.messageId);
  const inReplyTo = normalizeMessageId(record.inReplyTo);

  let threadId = await findThread(db, {
    replyTo: [...(inReplyTo ? [inReplyTo] : []), ...(record.references ?? [])],
    subject,
    contactIds: [...links.keys()],
    at: occurredAt,
  });
  if (threadId) {
    await db
      .update(emailThreads)
      .set({
        messageCount: sql`${emailThreads.messageCount} + 1`,
        lastMessageAt: sql`greatest(${emailThreads.lastMessageAt}, ${occurredAt.toISOString()}::timestamptz)`,
      })
      .where(eq(emailThreads.id, threadId));
  } else {
    const [thread] = await db
      .insert(emailThreads)
      .values({
        subject,
        normalizedSubject: normalizeSubject(subject) || null,
        lastMessageAt: occurredAt,
        messageCount: 1,
      })
      .returning({ id: emailThreads.id });
    threadId = thread!.id;
  }

  const text = record.bodyText && withoutUnsubscribeTokens(record.bodyText);
  const html =
    record.bodyHtml && record.bodyHtml.length <= HTML_MAX ? withoutUnsubscribeTokens(record.bodyHtml) : null;
  const [email] = await db
    .insert(emails)
    .values({
      direction: record.direction,
      origin: record.origin,
      status: record.status,
      messageId,
      inReplyTo,
      threadId,
      fromEmail: record.from.email,
      fromName: record.from.name ?? null,
      to: record.to,
      cc: record.cc ?? [],
      subject,
      bodyText: text?.slice(0, TEXT_MAX) ?? null,
      bodyHtml: html,
      occurredAt,
      userId: record.userId ?? null,
      accountId: record.accountId ?? null,
      teamId: record.teamId ?? null,
      templateId: record.templateId ?? null,
      error: record.error?.slice(0, 500) ?? null,
    })
    .returning({ id: emails.id });
  const emailId = email!.id;

  if (links.size > 0) {
    const active = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(inArray(contacts.id, [...links.keys()]), isNull(contacts.deletedAt)));
    const activeIds = new Set(active.map((row) => row.id));
    const rows = [...links].filter(([contactId]) => activeIds.has(contactId));
    if (rows.length > 0) {
      await db
        .insert(emailContacts)
        .values(rows.map(([contactId, role]) => ({ emailId, contactId, role })))
        .onConflictDoNothing();
    }
    if (record.timeline !== false) {
      for (const [contactId] of rows) {
        await addActivity(db, {
          entityType: "contact",
          entityId: contactId,
          type: "email",
          title: subject || "(no subject)",
          occurredAt,
          metadata: {
            emailId,
            direction: record.direction,
            origin: record.origin,
            status: record.status,
            from: record.from.email,
            snippet: snippetOf(text),
          },
          related: { type: "email", id: emailId },
          actor: record.actor,
        });
      }
    }
  }
  return emailId;
}
