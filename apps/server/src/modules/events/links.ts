import { createHmac } from "node:crypto";
import type { Locale } from "@crm/shared/locales";
import { sha256 } from "../../core/crypto";
import { config } from "../../config";

/**
 * Links of registrants. Both tokens are derived from the registration id with
 * AUTH_SECRET, so the same link can be put in every email (a mailing's merge
 * data, a re-sent confirmation) without storing it; the database keeps only
 * their SHA-256 hashes for lookups.
 *
 * - The confirmation link (double opt-in) works while the registration is
 *   pending and `confirmation_expires_at` lies ahead; confirming clears it.
 * - The manage link shows and changes the registration for as long as it
 *   exists. Treat it like the registrant's password for this one event.
 */

function derive(purpose: string, registrationId: string): string {
  return createHmac("sha256", config().AUTH_SECRET)
    .update(`${purpose}\n${registrationId}`)
    .digest("base64url");
}

export const confirmationToken = (registrationId: string) => derive("event-confirm", registrationId);
export const manageToken = (registrationId: string) => derive("event-manage", registrationId);
export const tokenHash = (token: string) => sha256(token);

/** Confirmation links expire seven days after they were (last) sent. */
export const CONFIRMATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function publicLink(path: string, params: Record<string, string | undefined>): string {
  const url = new URL(path, `${config().publicUrl}/`);
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  return url.toString();
}

export function eventPublicUrl(slug: string, locale?: Locale): string {
  return publicLink(`/public/events/${encodeURIComponent(slug)}`, { lang: locale });
}

export function eventIcsUrl(slug: string): string {
  return publicLink(`/public/events/${encodeURIComponent(slug)}/ics`, {});
}

export function confirmationUrl(registrationId: string, locale?: Locale): string {
  return publicLink("/public/events/confirm", { token: confirmationToken(registrationId), lang: locale });
}

export function manageUrl(registrationId: string, locale?: Locale): string {
  return publicLink("/public/events/manage", { token: manageToken(registrationId), lang: locale });
}

/** The staff app's page of an event. */
export function eventAppUrl(eventId: string): string {
  return new URL(`/events/${eventId}`, `${config().APP_URL}/`).toString();
}
