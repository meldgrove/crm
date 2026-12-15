import type { Locale } from "@crm/shared/locales";
import { findMergeFields } from "@crm/shared/api/email-merge";
import { escapeHtml } from "../../core/html";
import { signValue, verifySignedValue } from "../../core/crypto";
import { config } from "../../config";
import { renderEmail, type MergeData } from "../../email/merge";
import { unsubscribeLink } from "../../email/unsubscribe";

/**
 * How one mailing message is built for one recipient:
 *
 * 1. Merge fields are filled in from the recipient's snapshot (taken when the
 *    mailing started) and the recipient's unsubscribe link.
 * 2. A body without `{{unsubscribe.url}}` gets a short footer with the link,
 *    so every mailing can be unsubscribed from; the headers
 *    `List-Unsubscribe` and `List-Unsubscribe-Post` are always added.
 * 3. With tracking on, links (http and https, not the unsubscribe link) point
 *    to `/public/t/c/<token>` and an invisible image `/public/t/o/<token>` is
 *    added. Tokens are signed; a click token names the recipient and the
 *    link's position, and the redirect goes to the link at that position in
 *    the recipient's own message, so no other address can be reached.
 *
 * The same function renders the preview, the test copy, the message, and,
 * for a click, the list of links: so the positions always agree.
 */

const FOOTER = {
  en: { text: "You receive this email from {org}.", link: "Unsubscribe" },
  de: { text: "Du erhältst diese E-Mail von {org}.", link: "Abmelden" },
} satisfies Record<Locale, { text: string; link: string }>;

/** True when the texts use the unsubscribe link themselves. */
export function hasUnsubscribeField(...texts: (string | null | undefined)[]): boolean {
  return findMergeFields(...texts).includes("unsubscribe.url");
}

/** The body with the unsubscribe footer appended when it has no unsubscribe link of its own. */
export function withUnsubscribeFooter(bodyHtml: string, organizationName: string, locale: Locale): string {
  if (hasUnsubscribeField(bodyHtml)) return bodyHtml;
  const footer = FOOTER[locale];
  return `${bodyHtml}<hr><p>${escapeHtml(footer.text.replace("{org}", organizationName))} <a href="{{unsubscribe.url}}">${footer.link}</a></p>`;
}

// ---------------------------------------------------------------- tracking tokens

const PURPOSE = "mailing-tracking";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type TrackingTarget =
  { kind: "open"; recipientId: string } | { kind: "click"; recipientId: string; index: number };

export function openToken(recipientId: string): string {
  return signValue(PURPOSE, `o:${recipientId}`);
}

export function clickToken(recipientId: string, index: number): string {
  return signValue(PURPOSE, `c:${recipientId}:${index}`);
}

/** The target of a tracking token, or null when it is forged or damaged. */
export function readTrackingToken(token: string): TrackingTarget | null {
  if (!token || token.length > 300) return null;
  const payload = verifySignedValue(PURPOSE, token);
  if (!payload) return null;
  const [kind, recipientId, index] = payload.split(":");
  if (!recipientId || !UUID.test(recipientId)) return null;
  if (kind === "o" && index === undefined) return { kind: "open", recipientId };
  if (kind === "c" && index !== undefined && /^\d{1,4}$/.test(index)) {
    return { kind: "click", recipientId, index: Number(index) };
  }
  return null;
}

export function openUrl(recipientId: string): string {
  return `${config().publicUrl}/public/t/o/${openToken(recipientId)}`;
}

export function clickUrl(recipientId: string, index: number): string {
  return `${config().publicUrl}/public/t/c/${clickToken(recipientId, index)}`;
}

// ---------------------------------------------------------------- links

const LINK = /<a\b([^>]*?)\shref="([^"]*)"/gi;
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function decodeAttribute(value: string): string {
  return value.replace(/&(amp|quot|#39|#x27|lt|gt);/g, (entity) => ENTITIES[entity] ?? entity);
}

function isTrackable(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  // The unsubscribe link must work directly and is never counted as a click.
  return !url.startsWith(`${config().publicUrl}/public/unsubscribe`);
}

/** The trackable links of a rendered body, in order of appearance. */
export function trackableLinks(html: string): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(LINK)) {
    const url = decodeAttribute(match[2]!);
    if (isTrackable(url)) links.push(url);
  }
  return links;
}

/** Replaces each trackable link with its click-tracking URL. */
function rewriteLinks(html: string, recipientId: string): string {
  let index = 0;
  return html.replace(LINK, (whole, attributes: string, href: string) => {
    if (!isTrackable(decodeAttribute(href))) return whole;
    return `<a${attributes} href="${escapeHtml(clickUrl(recipientId, index++))}"`;
  });
}

// ---------------------------------------------------------------- messages

export type MailingContent = {
  subject: string;
  bodyHtml: string;
  trackOpens: boolean;
  trackClicks: boolean;
};

export type BuiltMessage = {
  subject: string;
  /** What is sent (with tracking when on). */
  html: string;
  text: string;
  /**
   * The copy for the email log: without tracking, and with an unsubscribe
   * link that does nothing (everyone who can read the contact sees it).
   */
  logged: { subject: string; html: string; text: string };
  headers: Record<string, string>;
};

export type MessageOptions = {
  organizationName: string;
  locale: Locale;
  /** The recipient's row id: turns tracking on (when the mailing tracks). Omit for previews and tests. */
  trackingId?: string | null;
  /** Unsubscribe link of a real recipient; omit for previews and tests (a link that does nothing). */
  unsubscribe?: { email: string; contactId: string | null } | null;
};

/** A link to the unsubscribe page that does nothing (test copies and previews). */
export function inertUnsubscribeUrl(): string {
  return `${config().publicUrl}/public/unsubscribe?token=test`;
}

/** Builds a mailing message for one recipient from its merge data. */
export function buildMessage(
  content: MailingContent,
  data: MergeData,
  options: MessageOptions,
): BuiltMessage {
  const link = options.unsubscribe
    ? unsubscribeLink({ email: options.unsubscribe.email, contactId: options.unsubscribe.contactId })
    : null;
  const merged: MergeData = { ...data, "unsubscribe.url": link?.url ?? inertUnsubscribeUrl() };
  const bodyHtml = withUnsubscribeFooter(content.bodyHtml, options.organizationName, options.locale);
  const rendered = renderEmail({ subject: content.subject, bodyHtml }, merged);
  const logged = link
    ? renderEmail(
        { subject: content.subject, bodyHtml },
        { ...merged, "unsubscribe.url": inertUnsubscribeUrl() },
      )
    : rendered;
  let html = rendered.html;
  if (options.trackingId && content.trackClicks) html = rewriteLinks(html, options.trackingId);
  if (options.trackingId && content.trackOpens) {
    html = `${html}<img src="${escapeHtml(openUrl(options.trackingId))}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`;
  }
  return {
    subject: rendered.subject,
    html,
    text: rendered.text,
    logged: { subject: logged.subject, html: logged.html, text: logged.text },
    headers: link ? { ...link.headers } : {},
  };
}
