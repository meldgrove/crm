import ical, { ICalCalendarMethod, ICalEventStatus } from "ical-generator";
import { config } from "../../config";
import { htmlToText } from "../../core/sanitize";
import { eventPublicUrl } from "./links";
import { formatLocation } from "./format";

export type IcsEvent = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  description: string | null;
  status: string;
  startAt: Date;
  endAt: Date | null;
  locationName: string | null;
  locationAddress: string | null;
  isOnline: boolean;
  onlineUrl: string | null;
  updatedAt: Date;
};

/**
 * An iCalendar file (RFC 5545) with the event, for "add to calendar" links
 * and confirmation emails. Times are written in UTC, which every calendar
 * shows in the reader's own zone. The online link is included only when
 * `includeOnlineUrl` is set (registrants, not the public page).
 */
export function buildIcs(event: IcsEvent, options: { organizationName: string; includeOnlineUrl?: boolean }) {
  const calendar = ical({
    name: event.title,
    prodId: { company: options.organizationName || "Meldgrove CRM", product: "events", language: "EN" },
    method: ICalCalendarMethod.PUBLISH,
  });
  const url = eventPublicUrl(event.slug);
  const online = options.includeOnlineUrl && event.isOnline && event.onlineUrl ? event.onlineUrl : null;
  const description = [event.summary, event.description ? htmlToText(event.description) : null, online, url]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join("\n\n");
  const location = formatLocation(event) || online || null;
  calendar.createEvent({
    id: `event-${event.id}@${new URL(config().APP_URL).hostname}`,
    start: event.startAt,
    // Calendars need an end; without one the entry lasts an hour.
    end: event.endAt ?? new Date(event.startAt.getTime() + 60 * 60 * 1000),
    summary: event.title,
    description: description || null,
    location,
    url,
    stamp: new Date(),
    lastModified: event.updatedAt,
    sequence: Math.floor(event.updatedAt.getTime() / 1000) % 2_000_000_000,
    status: event.status === "cancelled" ? ICalEventStatus.CANCELLED : ICalEventStatus.CONFIRMED,
  });
  return calendar.toString();
}

/** The `.ics` file as an email attachment. */
export function icsAttachment(event: IcsEvent, organizationName: string) {
  return {
    filename: `${event.slug}.ics`,
    contentType: "text/calendar; charset=utf-8; method=PUBLISH",
    content: Buffer.from(buildIcs(event, { organizationName, includeOnlineUrl: true }), "utf8").toString(
      "base64",
    ),
  };
}
