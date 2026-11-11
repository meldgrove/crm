import type { FilterRule, FilterState } from "@crm/shared/filters";
import { ALL_RECORDS_VIEW, type ListSearch } from "@/lib/records";

/**
 * Quick filters of the meeting list. Each is a plain list filter in the URL
 * (so it can be refined, saved as a view or shared):
 *
 * - Upcoming: starting today or later, soonest first.
 * - Past: started before today, latest first.
 * - Mine: owned by the signed-in person.
 *
 * "Today" is a calendar day in the organization's time zone, as the server
 * reads day values in date filters.
 */
export const QUICK_FILTERS = ["all", "upcoming", "past", "mine"] as const;
export type QuickFilter = (typeof QUICK_FILTERS)[number];

/** Upcoming reaches this far ahead (the longest range a filter allows). */
const UPCOMING_DAYS = 3650;

/** `YYYY-MM-DD` of `now` in a time zone. */
export function dayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

const single = (rule: FilterRule): FilterState => ({
  connector: "and",
  groups: [{ connector: "and", rules: [rule] }],
});

/** The search params of a quick filter (other params such as the search text stay). */
export function quickFilterSearch(
  filter: QuickFilter,
  context: { userId: string; today: string },
): Partial<ListSearch> {
  switch (filter) {
    case "upcoming":
      return {
        filter: single({ field: "startAt", operator: "in_next_days", value: UPCOMING_DAYS }),
        sort: "startAt",
        direction: "asc",
        view: undefined,
      };
    case "past":
      return {
        filter: single({ field: "startAt", operator: "lt", value: context.today }),
        sort: "startAt",
        direction: "desc",
        view: undefined,
      };
    case "mine":
      return {
        filter: single({ field: "ownerId", operator: "equals", value: context.userId }),
        sort: undefined,
        direction: undefined,
        view: undefined,
      };
    case "all":
      return { filter: undefined, sort: undefined, direction: undefined, view: ALL_RECORDS_VIEW };
  }
}

/** The quick filter the list shows, or null for any other filter or a saved view. */
export function activeQuickFilter(search: ListSearch, userId: string): QuickFilter | null {
  if (search.view && search.view !== ALL_RECORDS_VIEW) return null;
  const rules = search.filter?.groups.flatMap((group) => group.rules) ?? [];
  if (rules.length === 0) return "all";
  if (rules.length > 1) return null;
  const [rule] = rules as [FilterRule];
  if (rule.field === "startAt" && rule.operator === "in_next_days") return "upcoming";
  if (rule.field === "startAt" && rule.operator === "lt") return "past";
  if (rule.field === "ownerId" && rule.operator === "equals" && rule.value === userId) return "mine";
  return null;
}
