import { describe, expect, it } from "vitest";
import type { FilterRule } from "@crm/shared/filters";
import { audienceFromDraft, countedAudience, draftFromAudience, type AudienceDraft } from "./audience-draft";

const fields = [
  { key: "addressCountry", kind: "text" },
  { key: "tags", kind: "tags" },
] as const;
const country: FilterRule = { field: "addressCountry", operator: "equals", value: "DE" };
const withRules = (...rules: FilterRule[]): AudienceDraft => ({
  ...draftFromAudience(null),
  kind: "filter",
  filters: { connector: "and", groups: rules.length ? [{ connector: "and", rules }] : [] },
});

describe("audienceFromDraft", () => {
  it("is incomplete while a condition is unfinished, instead of leaving it out", () => {
    const unfinished = withRules(country, { field: "tags", operator: "not_in", value: [] });
    expect(audienceFromDraft(unfinished, [...fields])).toBeNull();
    expect(countedAudience(unfinished, [...fields])).toEqual({
      kind: "filter",
      filters: { connector: "and", groups: [{ connector: "and", rules: [country] }] },
    });
    const finished = withRules(country, { field: "tags", operator: "not_in", value: ["Donor"] });
    expect(audienceFromDraft(finished, [...fields])).toEqual({ kind: "filter", filters: finished.filters });
  });

  it("needs at least one condition", () => {
    expect(audienceFromDraft(withRules(), [...fields])).toBeNull();
  });
});
