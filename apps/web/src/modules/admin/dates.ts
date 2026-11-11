/** Offset of a time zone from UTC at an instant, in milliseconds. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant a calendar day (`2026-05-01`) starts in a time zone, as ISO.
 * `addDays` moves to a later day first (1 gives the exclusive end of the day).
 */
export function dayStartInZone(date: string, timeZone: string, addDays = 0): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const utcMidnight = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + addDays);
  // Two passes settle days on which the offset changes.
  let instant = utcMidnight - zoneOffset(utcMidnight, timeZone);
  instant = utcMidnight - zoneOffset(instant, timeZone);
  return new Date(instant).toISOString();
}

/** A short duration: "45 s", "12 min", "3 h", "2 d". */
export function durationParts(seconds: number): {
  unit: "seconds" | "minutes" | "hours" | "days";
  count: number;
} {
  if (seconds < 90) return { unit: "seconds", count: Math.round(seconds) };
  if (seconds < 90 * 60) return { unit: "minutes", count: Math.round(seconds / 60) };
  if (seconds < 36 * 3600) return { unit: "hours", count: Math.round(seconds / 3600) };
  return { unit: "days", count: Math.round(seconds / 86_400) };
}
