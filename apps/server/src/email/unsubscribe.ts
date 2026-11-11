import { eq } from "drizzle-orm";
import type { Locale } from "@crm/shared/locales";
import type { DbOrTx } from "../db/client";
import { contacts } from "../db/schema";
import { addressHash, signValue, verifySignedValue } from "../core/crypto";
import { config } from "../config";
import { suppress, suppressAddressHash } from "./suppression";

/**
 * Unsubscribe links. The token is signed (purpose `unsubscribe`) and carries
 * the contact id and a keyed hash of the address, never the address itself,
 * so links in forwarded mail or proxy logs reveal nothing. It does not expire.
 *
 * Unsubscribing suppresses the address (reason `unsubscribed`): mailings skip
 * it from then on, and every active contact with that address is marked.
 */
const PURPOSE = "unsubscribe";
const VERSION = "v1";

export type UnsubscribeTarget = { contactId: string | null; addressHash: string };

export function unsubscribeToken(input: { email: string; contactId?: string | null }): string {
  return signValue(PURPOSE, `${VERSION}:${input.contactId ?? ""}:${addressHash(input.email)}`);
}

/** The token's target, or null for a forged, damaged or unknown token. */
export function readUnsubscribeToken(token: string): UnsubscribeTarget | null {
  if (token.length > 1000) return null;
  const payload = verifySignedValue(PURPOSE, token);
  if (!payload) return null;
  const match = /^v1:([0-9a-f-]{36})?:([0-9a-f]{64})$/.exec(payload);
  if (!match) return null;
  return { contactId: match[1] ?? null, addressHash: match[2]! };
}

export type UnsubscribeLink = {
  url: string;
  /** Add to the message: one-click unsubscribe (RFC 8058) for mail clients. */
  headers: { "List-Unsubscribe": string; "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
};

/** The unsubscribe page URL and List-Unsubscribe headers for one recipient. */
export function unsubscribeLink(input: {
  email: string;
  contactId?: string | null;
  locale?: Locale;
}): UnsubscribeLink {
  const url = new URL("/public/unsubscribe", config().publicUrl);
  url.searchParams.set("token", unsubscribeToken(input));
  if (input.locale) url.searchParams.set("lang", input.locale);
  return {
    url: url.toString(),
    headers: {
      "List-Unsubscribe": `<${url.toString()}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

/**
 * Applies a token: suppresses the address it was issued for. Returns false for
 * an invalid token. Idempotent. When the contact is gone or no longer has the
 * address, the hash alone is suppressed, which still stops mail to it.
 */
export async function unsubscribeWithToken(db: DbOrTx, token: string): Promise<boolean> {
  const target = readUnsubscribeToken(token);
  if (!target) return false;
  let address: string | null = null;
  if (target.contactId) {
    const [contact] = await db
      .select({ email: contacts.email, additionalEmails: contacts.additionalEmails })
      .from(contacts)
      .where(eq(contacts.id, target.contactId))
      .limit(1);
    const candidates = contact ? [contact.email, ...contact.additionalEmails] : [];
    address = candidates.find((email) => email && addressHash(email) === target.addressHash) ?? null;
  }
  if (address) {
    await suppress(db, { email: address, reason: "unsubscribed", source: "unsubscribe_link" });
  } else {
    await suppressAddressHash(db, {
      addressHash: target.addressHash,
      reason: "unsubscribed",
      source: "unsubscribe_link",
    });
  }
  return true;
}
