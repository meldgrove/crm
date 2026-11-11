import { and, eq, inArray } from "drizzle-orm";
import { EVENT_MERGE_FIELDS } from "@crm/shared/api/events";
import { isLocale, type Locale } from "@crm/shared/locales";
import type { DbOrTx } from "../../db/client";
import { eventRegistrations } from "../../db/schema";
import { registerMergeFields } from "../../email/merge";
import { formatDate, formatLocation, formatTime, STATUS_LABELS } from "./format";
import { eventPublicUrl, manageUrl } from "./links";
import type { EventRow } from "./model";

/**
 * Merge fields of event emails: `event.*` (the same for every recipient) and
 * `registration.*` (each recipient's own registration). Registered at module
 * load, so composers and previews know them.
 */
registerMergeFields(EVENT_MERGE_FIELDS);

const localeOf = (event: Pick<EventRow, "locale">): Locale => (isLocale(event.locale) ? event.locale : "en");

/** `event.*` values: dates and times in the event's zone and language. */
export function eventMergeData(event: EventRow): Record<string, string> {
  const locale = localeOf(event);
  return {
    "event.title": event.title,
    "event.date": formatDate(event.startAt, event.timeZone, locale),
    "event.startTime": formatTime(event.startAt, event.timeZone, locale),
    "event.endTime": event.endAt ? formatTime(event.endAt, event.timeZone, locale) : "",
    "event.timeZone": event.timeZone,
    "event.location": event.locationName ?? "",
    "event.address": formatLocation({ locationName: null, locationAddress: event.locationAddress }),
    "event.onlineUrl": event.isOnline && event.onlineUrl ? event.onlineUrl : "",
    "event.url": eventPublicUrl(event.slug, locale),
  };
}

/**
 * The `recipientMergeData` of an event mailing: `event.*` for everyone and
 * `registration.*` for recipients with a registration (empty otherwise, e.g.
 * segment members who never registered).
 */
export function recipientMergeData(event: EventRow) {
  const shared = eventMergeData(event);
  return async (db: DbOrTx, contactIds: string[]): Promise<Map<string, Record<string, string>>> => {
    const result = new Map<string, Record<string, string>>();
    for (const id of contactIds) {
      result.set(id, { ...shared, "registration.status": "", "registration.manageUrl": "" });
    }
    for (let offset = 0; offset < contactIds.length; offset += 1000) {
      const batch = contactIds.slice(offset, offset + 1000);
      const rows = await db
        .select({
          id: eventRegistrations.id,
          contactId: eventRegistrations.contactId,
          status: eventRegistrations.status,
          locale: eventRegistrations.locale,
        })
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, event.id), inArray(eventRegistrations.contactId, batch)));
      for (const row of rows) {
        const locale = isLocale(row.locale) ? row.locale : localeOf(event);
        result.set(row.contactId, {
          ...shared,
          // In the mailing's language (the event's), like the dates.
          "registration.status": STATUS_LABELS[localeOf(event)][row.status],
          "registration.manageUrl": manageUrl(row.id, locale),
        });
      }
    }
    return result;
  };
}
