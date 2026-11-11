import type { Locale } from "@crm/shared/locales";

/** Event times are shown in the event's time zone, with the zone named. */

const TAGS: Record<string, string> = { en: "en-GB", de: "de-DE" };

function safeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

function dayOf(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(date);
}

/** "12 Jun 2027, 14:00–18:00 (Europe/Vienna)". */
export function formatEventWhen(
  event: { startAt: string; endAt: string | null; timeZone: string },
  locale: Locale | string,
): string {
  const zone = safeZone(event.timeZone);
  const tag = TAGS[locale] ?? locale;
  const start = new Date(event.startAt);
  const dateTime = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: zone });
  const time = new Intl.DateTimeFormat(tag, { timeStyle: "short", timeZone: zone });
  let text = dateTime.format(start);
  if (event.endAt) {
    const end = new Date(event.endAt);
    text += dayOf(start, zone) === dayOf(end, zone) ? `–${time.format(end)}` : ` – ${dateTime.format(end)}`;
  }
  return `${text} (${event.timeZone})`;
}

/** One instant in the event's zone: "12 Jun 2027, 14:00". */
export function formatInZone(iso: string, timeZone: string, locale: Locale | string): string {
  return new Intl.DateTimeFormat(TAGS[locale] ?? locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: safeZone(timeZone),
  }).format(new Date(iso));
}
