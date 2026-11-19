import type { DateFormat, NumberFormat, ResolvedPreferences } from "./preferences";

/**
 * Formatting of dates, times and numbers for people, following their
 * preferences (staff app) or a locale (public pages, emails). Machine formats
 * (API, CSV) are always ISO and plain numbers.
 */

/** The Intl locale that writes dates in each date format. */
export const DATE_LOCALE: Record<DateFormat, string> = {
  iso: "sv-SE",
  "day-first": "en-GB",
  "month-first": "en-US",
};
const NUMBER_LOCALE: Record<NumberFormat, string> = {
  "1,234.56": "en-US",
  "1.234,56": "de-DE",
  "1 234,56": "fr-FR",
};

export type Formatter = {
  date(value: Date | string | null | undefined): string;
  dateTime(value: Date | string | null | undefined): string;
  time(value: Date | string | null | undefined): string;
  number(value: number | string | null | undefined, digits?: number): string;
  currency(value: number | string | null | undefined, currency: string): string;
  relative(value: Date | string | null | undefined, now?: Date): string;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

export function createFormatter(
  preferences: Pick<ResolvedPreferences, "dateFormat" | "numberFormat" | "timeZone" | "locale">,
): Formatter {
  const dateLocale = DATE_LOCALE[preferences.dateFormat];
  const numberLocale = NUMBER_LOCALE[preferences.numberFormat];
  const hour12 = preferences.dateFormat === "month-first";
  const dateFormat = new Intl.DateTimeFormat(dateLocale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: preferences.timeZone,
  });
  // Date-only values ("2026-05-01") keep their calendar day in every zone.
  const calendarDate = new Intl.DateTimeFormat(dateLocale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  });
  const timeFormat = new Intl.DateTimeFormat(dateLocale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12,
    timeZone: preferences.timeZone,
  });
  const relative = new Intl.RelativeTimeFormat(preferences.locale, { numeric: "auto" });
  return {
    date(value) {
      if (value == null || value === "") return "";
      if (typeof value === "string" && ISO_DATE.test(value))
        return calendarDate.format(new Date(`${value}T00:00:00Z`));
      return dateFormat.format(toDate(value));
    },
    dateTime(value) {
      if (value == null || value === "") return "";
      const date = toDate(value);
      return `${dateFormat.format(date)} ${timeFormat.format(date)}`;
    },
    time(value) {
      if (value == null || value === "") return "";
      return timeFormat.format(toDate(value));
    },
    number(value, digits) {
      if (value == null || value === "") return "";
      const number = typeof value === "string" ? Number(value) : value;
      if (!Number.isFinite(number)) return String(value);
      return new Intl.NumberFormat(
        numberLocale,
        digits === undefined ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits },
      ).format(number);
    },
    currency(value, currency) {
      if (value == null || value === "") return "";
      const number = typeof value === "string" ? Number(value) : value;
      if (!Number.isFinite(number)) return String(value);
      return new Intl.NumberFormat(numberLocale, { style: "currency", currency }).format(number);
    },
    relative(value, now = new Date()) {
      if (value == null || value === "") return "";
      const seconds = Math.round((toDate(value).getTime() - now.getTime()) / 1000);
      const abs = Math.abs(seconds);
      if (abs < 60) return relative.format(seconds, "second");
      if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
      if (abs < 86_400) return relative.format(Math.round(seconds / 3600), "hour");
      if (abs < 30 * 86_400) return relative.format(Math.round(seconds / 86_400), "day");
      if (abs < 365 * 86_400) return relative.format(Math.round(seconds / (30 * 86_400)), "month");
      return relative.format(Math.round(seconds / (365 * 86_400)), "year");
    },
  };
}

/** Formatting for public pages and emails in a locale and time zone. */
export function publicFormatter(locale: "en" | "de", timeZone: string) {
  const dateTime = new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-GB", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short",
  });
  const date = new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-GB", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone,
  });
  const time = new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
  return {
    dateTime: (value: Date) => dateTime.format(value),
    date: (value: Date) => date.format(value),
    time: (value: Date) => time.format(value),
  };
}

/** A display name for a contact. */
export function contactName(contact: { firstName?: string | null; lastName?: string | null }): string {
  return [contact.firstName, contact.lastName].filter((part) => part && part.trim()).join(" ");
}
