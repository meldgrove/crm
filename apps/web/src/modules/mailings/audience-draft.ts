import type { MailingAudienceInput, MailingAudienceKind } from "@crm/shared/api/mailings";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { EMPTY_FILTER, ruleCount, type FilterState } from "@crm/shared/filters";
import { cleanFilter, hasUnfinishedRule } from "@/lib/records";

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
};

export function draftFromAudience(audience: MailingAudienceInput | null): AudienceDraft {
  return {
    kind: audience?.kind ?? null,
    contactIds: audience?.kind === "contacts" ? audience.contactIds : [],
    segmentId: audience?.kind === "segment" ? audience.segmentId : null,
    filters: audience?.kind === "filter" ? audience.filters : EMPTY_FILTER,
  };
}

export function audienceFromDraft(
  draft: AudienceDraft,
  fields: Pick<FieldDescriptor, "key" | "kind">[],
): MailingAudienceInput | null {
  if (draft.kind === "filter" && hasUnfinishedRule(draft.filters, fields)) return null;
  return countedAudience(draft, fields);
}

/** The audience for the live count, which leaves out conditions that are not complete yet. */
export function countedAudience(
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
    default:
      return null;
  }
}
