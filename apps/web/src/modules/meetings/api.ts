import { queryOptions } from "@tanstack/react-query";
import type { Meeting, RelatedMeetings } from "@crm/shared/api/meetings";
import { api, apiUrl } from "@/lib/api";
import { recordKeys } from "@/lib/records";

export const meetingKeys = {
  all: ["meetings"] as const,
  detail: (id: string) => recordKeys.detail("meeting", id),
  related: (anchor: RelatedAnchor) => ["meetings", "related", anchor] as const,
};

export function meetingQuery(id: string) {
  return queryOptions({
    queryKey: meetingKeys.detail(id),
    queryFn: ({ signal }) => api.get<Meeting>(`/meetings/${id}`, undefined, signal),
  });
}

/** The record a related list belongs to. */
export type RelatedAnchor = { contactId: string } | { organizationId: string } | { dealId: string };

export function relatedMeetingsQuery(anchor: RelatedAnchor, limit = 5) {
  return queryOptions({
    queryKey: [...meetingKeys.related(anchor), limit] as const,
    queryFn: ({ signal }) => api.get<RelatedMeetings>("/meetings/related", { ...anchor, limit }, signal),
  });
}

/** The iCalendar file of a meeting (a same-origin download that uses the session cookie). */
export function icsUrl(id: string): string {
  return apiUrl(`/meetings/${id}/ics`);
}

/** Field keys of the details card on the meeting page, in display order. */
export const DETAIL_FIELDS = ["status", "startAt", "endAt", "location", "meetingUrl", "ownerId", "teamId"];
