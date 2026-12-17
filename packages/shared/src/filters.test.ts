import { describe, expect, it } from "vitest";
import { filterStateSchema, MAX_FILTER_RULES, parseFilterParam, type FilterState } from "./filters";

const filter = (groups: number, rules: number): FilterState => ({
  connector: "and",
  groups: Array.from({ length: groups }, () => ({
    connector: "or" as const,
    rules: Array.from({ length: rules }, () => ({
      field: "lastName",
      operator: "contains" as const,
      value: "a",
    })),
  })),
});

describe("filter limits", () => {
  // Segments, saved views and mailing audiences send the filter as JSON, lists as a parameter.
  it("counts the rules of all groups together", () => {
    expect(filterStateSchema.safeParse(filter(2, MAX_FILTER_RULES / 2)).success).toBe(true);
    const result = filterStateSchema.safeParse(filter(20, MAX_FILTER_RULES));
    expect(result.error?.issues.map((issue) => issue.message)).toEqual(["At most 100 filter rules"]);
  });

  it("names the problem of a filter parameter", () => {
    expect(parseFilterParam(JSON.stringify(filter(1, 1)))).toEqual(filter(1, 1));
    expect(() => parseFilterParam(JSON.stringify(filter(3, 50)))).toThrow("At most 100 filter rules");
    expect(() => parseFilterParam('{"connector":"and"}')).toThrow("invalid format");
    expect(() => parseFilterParam("{")).toThrow("not valid JSON");
  });
});
