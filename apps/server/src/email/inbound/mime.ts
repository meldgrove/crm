import { createHash } from "node:crypto";
import { simpleParser, type AddressObject, type EmailAddress as ParsedAddress } from "mailparser";
import { normalizeMessageId } from "../log";

/**
 * Parsing of received raw messages (RFC 5322 / MIME) for email logging.
 * Only what logging needs: addresses, threading headers, subject, date and
 * the text and HTML bodies. Attachments are not stored.
 */
export const MAX_INBOUND_BYTES = 10 * 1024 * 1024;

/**
 * Limits of an HTML body. Parsing needs quadratic time in how deep elements
 * are nested, and anyone can send a mail that is nothing but opening tags: at
 * 10 MB it would keep the server busy for most of an hour. Newsletters have a
 * few thousand tags.
 */
const MAX_HTML_LENGTH = 2 * 1024 * 1024;
const MAX_HTML_TAGS = 50_000;

/** To and Cc each; a header may hold tens of thousands of addresses. */
const MAX_ADDRESSES = 1000;

/** Headers a message may have only once (RFC 5322, RFC 2045) and the CRM reads. */
const SINGLE_HEADERS = new Set([
  "from",
  "to",
  "cc",
  "subject",
  "date",
  "message-id",
  "in-reply-to",
  "references",
  "content-type",
  "content-transfer-encoding",
]);

const HEADER_BYTES = 512 * 1024;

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

/**
 * Text PostgreSQL can store: without NUL characters, and without half an
 * emoji (a cut may leave one), which JSON columns refuse. Either would fail
 * the whole message.
 */
function storable(text: string): string {
  return text.replaceAll("\u0000", "").toWellFormed();
}

/** The HTML body, or null for one that is too large or has too many tags to parse safely. */
function parseableHtml(html: string | false | undefined): string | null {
  if (!html || !html.trim() || html.length > MAX_HTML_LENGTH) return null;
  const tag = /<\/?[a-z]/gi;
  for (let tags = 0; tag.test(html); tags++) if (tags === MAX_HTML_TAGS) return null;
  return storable(html);
}

function addresses(value: AddressObject | AddressObject[] | undefined): MailAddress[] {
  const objects = value ? (Array.isArray(value) ? value : [value]) : [];
  const seen = new Set<string>();
  const result: MailAddress[] = [];
  for (const entry of flatten(objects.flatMap((object) => object.value))) {
    const email = entry.address?.trim().toLowerCase();
    if (!email || email.length > 320 || !ADDRESS.test(email) || seen.has(email)) continue;
    if (result.length === MAX_ADDRESSES) break;
    seen.add(email);
    result.push({
      email: storable(email),
      name: entry.name ? storable(entry.name.trim().slice(0, 200)) || null : null,
    });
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
    maxHtmlLengthToParse: MAX_HTML_LENGTH,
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
    subject:
      storable(mail.subject ?? "")
        .replace(/[\r\n]+/g, " ")
        .trim() || null,
    date,
    html: parseableHtml(mail.html),
    text: mail.text?.trim() ? storable(mail.text) : null,
  };
}

/** The header block of a raw message (up to the first empty line), unfolded into lines. */
export function headerLines(raw: Buffer | string): string[] {
  const text = typeof raw === "string" ? raw : raw.subarray(0, HEADER_BYTES).toString("latin1");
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

/**
 * True when a header that belongs into a message once is there several times,
 * or the headers are too long to tell. A signature covers the lowest of
 * several headers while mail programs, and the CRM, show the highest: whoever
 * has a signed message could put another subject or recipient on top of it.
 */
export function hasRepeatedHeaders(raw: Buffer): boolean {
  const start = raw.subarray(0, HEADER_BYTES).toString("latin1");
  if (raw.length > HEADER_BYTES && !/\r?\n\r?\n/.test(start)) return true;
  const seen = new Set<string>();
  for (const line of headerLines(raw)) {
    const name = line
      .slice(0, Math.max(0, line.indexOf(":")))
      .trim()
      .toLowerCase();
    if (!SINGLE_HEADERS.has(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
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
