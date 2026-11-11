import type { MailingAudienceInput, MailingAudienceKind, MailingEventStatus } from "@crm/shared/api/mailings";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { EMPTY_FILTER, ruleCount, type FilterState } from "@crm/shared/filters";
import { cleanFilter, type Ref } from "@/lib/records";

/**
 * The audience while it is being edited: every kind keeps its own input, so
 * switching kinds back and forth loses nothing. `audienceFromDraft` turns it
 * into the API's audience, or null while it is incomplete.
 */
export type AudienceDraft = {
  kind: MailingAudienceKind | null;
  contactIds: string[];
  segmentId: string | null;
  filters: FilterState;
  event: Ref | null;
  statuses: MailingEventStatus[];
};

export const DEFAULT_EVENT_STATUSES: MailingEventStatus[] = ["registered"];

export function draftFromAudience(
  audience: MailingAudienceInput | null,
  label: string | null,
): AudienceDraft {
  return {
    kind: audience?.kind ?? null,
    contactIds: audience?.kind === "contacts" ? audience.contactIds : [],
    segmentId: audience?.kind === "segment" ? audience.segmentId : null,
    filters: audience?.kind === "filter" ? audience.filters : EMPTY_FILTER,
    event: audience?.kind === "event" ? { id: audience.eventId, label: label ?? audience.eventId } : null,
    statuses: audience?.kind === "event" ? audience.statuses : DEFAULT_EVENT_STATUSES,
  };
}

export function audienceFromDraft(
  draft: AudienceDraft,
  fields: Pick<FieldDescriptor, "key" | "kind">[],
): MailingAudienceInput | null {
  switch (draft.kind) {
    case "contacts":
      return draft.contactIds.length > 0 ? { kind: "contacts", contactIds: draft.contactIds } : null;
    case "segment":
      return draft.segmentId ? { kind: "segment", segmentId: draft.segmentId } : null;
    case "filter": {
      const filters = cleanFilter(draft.filters, fields);
      return ruleCount(filters) > 0 ? { kind: "filter", filters } : null;
    }
    case "event":
      return draft.event && draft.statuses.length > 0
        ? { kind: "event", eventId: draft.event.id, statuses: draft.statuses }
        : null;
    default:
      return null;
  }
}
