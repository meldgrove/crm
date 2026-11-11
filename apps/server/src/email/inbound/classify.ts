import type { MailAddress } from "./mime";
import { domainOf } from "./mime";

/**
 * Who a logged message is about. Pure: the caller loads users and domains.
 *
 * - From is an active user → `outbound`: the user wrote to the external
 *   people in To and Cc.
 * - Else an active user is in To or Cc → `inbound`: an external person (From)
 *   wrote to that user; other external recipients are linked too.
 * - Mail among staff only (users, the organization's own domains, the logging
 *   mailbox) is never logged.
 */
export type Participant = MailAddress & { role: "from" | "to" | "cc" };

export type Classification =
  | { kind: "outbound"; userId: string; externals: Participant[] }
  | { kind: "inbound"; userId: string; externals: Participant[] }
  | { kind: "ignored"; reason: "no_sender" | "no_user" | "internal_only" };

export type ClassifyInput = {
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  /** Active users by lowercase address. */
  users: Map<string, string>;
  /** Domains of the organization (user address domains, free-mail domains excluded). */
  ownDomains: Set<string>;
  /** Addresses of the logging mailbox itself, never participants. */
  ignoredAddresses: Set<string>;
};

export function classifyMessage(input: ClassifyInput): Classification {
  if (!input.from) return { kind: "ignored", reason: "no_sender" };
  const internal = (email: string) =>
    input.users.has(email) ||
    input.ignoredAddresses.has(email) ||
    input.ownDomains.has(domainOf(email) ?? "");
  const recipients: Participant[] = [
    ...input.to.map((address) => ({ ...address, role: "to" as const })),
    ...input.cc.map((address) => ({ ...address, role: "cc" as const })),
  ].filter((recipient) => !input.ignoredAddresses.has(recipient.email));
  const externals = recipients.filter((recipient) => !internal(recipient.email));

  const fromUser = input.users.get(input.from.email);
  if (fromUser) {
    if (externals.length === 0) return { kind: "ignored", reason: "internal_only" };
    return { kind: "outbound", userId: fromUser, externals };
  }
  const recipientUser =
    input.to.map((address) => input.users.get(address.email)).find(Boolean) ??
    input.cc.map((address) => input.users.get(address.email)).find(Boolean);
  if (!recipientUser) return { kind: "ignored", reason: "no_user" };
  if (internal(input.from.email)) return { kind: "ignored", reason: "internal_only" };
  return {
    kind: "inbound",
    userId: recipientUser,
    externals: [{ ...input.from, role: "from" }, ...externals],
  };
}

/** Public mail providers: a user's address there does not make the domain the organization's. */
export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.de",
  "hotmail.com",
  "hotmail.de",
  "hotmail.co.uk",
  "hotmail.fr",
  "live.com",
  "live.de",
  "msn.com",
  "yahoo.com",
  "yahoo.de",
  "yahoo.fr",
  "yahoo.co.uk",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "aol.de",
  "gmx.de",
  "gmx.net",
  "gmx.at",
  "gmx.ch",
  "gmx.com",
  "web.de",
  "t-online.de",
  "freenet.de",
  "arcor.de",
  "posteo.de",
  "posteo.net",
  "mailbox.org",
  "protonmail.com",
  "protonmail.ch",
  "proton.me",
  "pm.me",
  "tutanota.com",
  "tutanota.de",
  "tuta.io",
  "zoho.com",
  "mail.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
  "fastmail.com",
  "hey.com",
  "bluewin.ch",
  "orange.fr",
  "free.fr",
  "laposte.net",
  "libero.it",
]);

/** The organization's own domains: domains of user addresses that are not public mail providers. */
export function ownDomainsOf(userEmails: Iterable<string>): Set<string> {
  const domains = new Set<string>();
  for (const email of userEmails) {
    const domain = domainOf(email);
    if (domain && !FREE_MAIL_DOMAINS.has(domain)) domains.add(domain);
  }
  return domains;
}

const ROLE_LOCAL_PARTS = new Set([
  "postmaster",
  "mailer-daemon",
  "noreply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "bounce",
  "bounces",
  "abuse",
  "notifications",
  "notification",
  "newsletter",
  "unsubscribe",
  "root",
  "daemon",
]);

/**
 * True for an address that plausibly belongs to a person or a team someone
 * writes to: not a no-reply, bounce or system address, and not a generated
 * one (long random local parts, VERP and SRS addresses).
 */
export function isPersonAddress(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at <= 0) return false;
  const local = email.slice(0, at).toLowerCase();
  if (ROLE_LOCAL_PARTS.has(local)) return false;
  if (/no-?reply|bounce|mailer-daemon|^srs\d=|^prvs=|^msprvs/.test(local)) return false;
  if (/[a-z0-9]{24,}/.test(local) || /[=+].{16,}/.test(local)) return false;
  return true;
}

/** First and last name from a display name ("Ada Moreno", "Moreno, Ada"). */
export function namesFrom(displayName: string | null): { firstName: string | null; lastName: string | null } {
  const name = displayName?.replace(/["']/g, "").replace(/\s+/g, " ").trim();
  if (!name || name.includes("@")) return { firstName: null, lastName: null };
  if (name.includes(",")) {
    const [last, first] = name.split(",", 2).map((part) => part.trim());
    return { firstName: first || null, lastName: last || null };
  }
  const parts = name.split(" ");
  if (parts.length === 1) return { firstName: parts[0]!, lastName: null };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts.at(-1)! };
}
