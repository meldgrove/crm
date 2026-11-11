import type { Locale } from "@crm/shared/locales";
import type { RegistrationStatus } from "@crm/shared/api/events";

/**
 * Dates and labels of events for registrants (public pages, emails, merge
 * fields): in the event's time zone and the reader's language.
 */

type Moment = { startAt: Date; endAt: Date | null; timeZone: string };

const tag = (locale: Locale) => (locale === "de" ? "de-DE" : "en-GB");

function safeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

export function formatDate(value: Date, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(tag(locale), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: safeZone(timeZone),
  }).format(value);
}

export function formatTime(value: Date, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(tag(locale), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: safeZone(timeZone),
  }).format(value);
}

/** The short name of the zone at that moment, e.g. "CEST" or "GMT+2". */
export function zoneName(value: Date, timeZone: string, locale: Locale): string {
  const parts = new Intl.DateTimeFormat(tag(locale), {
    timeZoneName: "short",
    timeZone: safeZone(timeZone),
  }).formatToParts(value);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

function dayKey(value: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: safeZone(timeZone) }).format(value);
}

/** "Saturday, 12 June 2027, 14:00–18:00 CEST", or a range over several days. */
export function formatWhen(event: Moment, locale: Locale): string {
  const zone = zoneName(event.startAt, event.timeZone, locale);
  const startDate = formatDate(event.startAt, event.timeZone, locale);
  const startTime = formatTime(event.startAt, event.timeZone, locale);
  if (!event.endAt) return `${startDate}, ${startTime} ${zone}`;
  const endTime = formatTime(event.endAt, event.timeZone, locale);
  if (dayKey(event.startAt, event.timeZone) === dayKey(event.endAt, event.timeZone)) {
    return `${startDate}, ${startTime}–${endTime} ${zone}`;
  }
  const endDate = formatDate(event.endAt, event.timeZone, locale);
  return `${startDate}, ${startTime} – ${endDate}, ${endTime} ${zoneName(event.endAt, event.timeZone, locale)}`;
}

/** Location lines: the place's name and address, joined. */
export function formatLocation(event: { locationName: string | null; locationAddress: string | null }) {
  return [event.locationName, event.locationAddress?.replace(/\s*\n\s*/g, ", ")]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(", ");
}

export const STATUS_LABELS: Record<Locale, Record<RegistrationStatus, string>> = {
  en: {
    pending: "Awaiting confirmation",
    registered: "Registered",
    waitlisted: "On the waitlist",
    cancelled: "Cancelled",
    attended: "Checked in",
    no_show: "Did not attend",
  },
  de: {
    pending: "Wartet auf Bestätigung",
    registered: "Angemeldet",
    waitlisted: "Auf der Warteliste",
    cancelled: "Storniert",
    attended: "Eingecheckt",
    no_show: "Nicht erschienen",
  },
};
