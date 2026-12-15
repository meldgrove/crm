import { createHash } from "node:crypto";
import { simpleParser, type AddressObject, type EmailAddress as ParsedAddress } from "mailparser";
import { normalizeMessageId } from "../log";

/**
 * Parsing of received raw messages (RFC 5322 / MIME) for email logging.
 * Only what logging needs: addresses, threading headers, subject, date and
 * the text and HTML bodies. Attachments are not stored.
 */
export const MAX_INBOUND_BYTES = 10 * 1024 * 1024;

export type MailAddress = { email: string; name: string | null };

export type ParsedMessage = {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  from: MailAddress | null;
  /** More than one From address (allowed by RFC 5322, never trusted for logging). */
  multipleFrom: boolean;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string | null;
  date: Date | null;
  html: string | null;
  text: string | null;
};

/** Needs quadratic time on long input, so check the length first. */
const ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

function flatten(list: ParsedAddress[]): ParsedAddress[] {
  return list.flatMap((entry) => (entry.group ? flatten(entry.group) : [entry]));
}

function addresses(value: AddressObject | AddressObject[] | undefined): MailAddress[] {
  const objects = value ? (Array.isArray(value) ? value : [value]) : [];
  const seen = new Set<string>();
  const result: MailAddress[] = [];
  for (const entry of flatten(objects.flatMap((object) => object.value))) {
    const email = entry.address?.trim().toLowerCase();
    if (!email || email.length > 320 || !ADDRESS.test(email) || seen.has(email)) continue;
    seen.add(email);
    result.push({ email, name: entry.name?.trim().slice(0, 200) || null });
  }
  return result;
}

/** The last 50 Message-IDs of a header; of a very long one, only the end is read. */
function messageIds(value: string | string[] | undefined): string[] {
  const parts = (Array.isArray(value) ? value : value ? [value] : []).flatMap((part) => part.split(/\s+/));
  return parts
    .slice(-200)
    .map(normalizeMessageId)
    .filter((id): id is string => id !== null)
    .slice(-50);
}

/** Parses a raw message. Throws only for input that is not a message at all. */
export async function parseMessage(raw: Buffer): Promise<ParsedMessage> {
  const mail = await simpleParser(raw, {
    skipImageLinks: true,
    skipTextToHtml: true,
    skipTextLinks: true,
    maxHtmlLengthToParse: 2 * 1024 * 1024,
  });
  const from = addresses(mail.from);
  const date = mail.date && !Number.isNaN(mail.date.getTime()) ? mail.date : null;
  return {
    messageId: normalizeMessageId(mail.messageId),
    inReplyTo: messageIds(mail.inReplyTo)[0] ?? null,
    references: messageIds(mail.references),
    from: from[0] ?? null,
    multipleFrom: from.length > 1,
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    subject: mail.subject?.replace(/[\r\n]+/g, " ").trim() || null,
    date,
    html: typeof mail.html === "string" && mail.html.trim() ? mail.html : null,
    text: mail.text?.trim() ? mail.text : null,
  };
}

/** The header block of a raw message (up to the first empty line), unfolded into lines. */
export function headerLines(raw: Buffer | string): string[] {
  const text = typeof raw === "string" ? raw : raw.subarray(0, 512 * 1024).toString("latin1");
  const end = text.search(/\r?\n\r?\n/);
  const block = end === -1 ? text : text.slice(0, end);
  return block
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
}

/** Values of a header, top to bottom. */
export function headerValues(raw: Buffer | string, name: string): string[] {
  const prefix = `${name.toLowerCase()}:`;
  return headerLines(raw)
    .filter((line) => line.toLowerCase().startsWith(prefix))
    .map((line) => line.slice(prefix.length).trim());
}

/** SHA-256 of the normalized Message-ID, for de-duplication; null without one. */
export function messageIdHash(messageId: string | null | undefined): string | null {
  const normalized = normalizeMessageId(messageId);
  return normalized ? createHash("sha256").update(normalized.toLowerCase()).digest("hex") : null;
}

/** The domain of an address, lowercase. */
export function domainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() || null : null;
}
