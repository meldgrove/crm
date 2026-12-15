import { hasFullYear } from "@crm/shared/dates";

/**
 * Wall-clock times in a person's time zone for `<input type="datetime-local">`
 * ("YYYY-MM-DDTHH:mm"), independent of the browser's own zone.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** "YYYY-MM-DDTHH:mm" of an instant in `timeZone`. */
export function toZonedInput(date: Date, timeZone: string): string {
  const parts = partsFormatter(timeZone).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

/** The calendar day ("YYYY-MM-DD") of an instant in `timeZone`. */
export function zonedDay(date: Date, timeZone: string): string {
  return toZonedInput(date, timeZone).slice(0, 10);
}

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

function wallAsUtc(value: string): number | null {
  const match = WALL_TIME.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  return Date.UTC(year, month - 1, day, hour, minute);
}

/**
 * The instant of a "YYYY-MM-DDTHH:mm" wall time in `timeZone`, or null when it
 * is not one or its year has two digits (`Date.UTC` would read 0026 as 1926).
 */
export function fromZonedInput(value: string, timeZone: string): Date | null {
  const target = wallAsUtc(value);
  if (target === null || !hasFullYear(value)) return null;
  // The zone's offset at an instant: its wall time minus the instant.
  const offset = (instant: number) =>
    (wallAsUtc(toZonedInput(new Date(instant), timeZone)) ?? instant) - instant;
  const first = target - offset(target);
  // A second pass settles instants near a daylight-saving change.
  return new Date(target - offset(first));
}
