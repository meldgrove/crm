import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { FilterRule, FilterState } from "@crm/shared/filters";
import { FILTER_OPERATORS_BY_KIND } from "@crm/shared/filters";
import { FIELD_KINDS, type FieldKind } from "@crm/shared/api/records";
import { systemPrincipal } from "../auth/principal";
import { AppError } from "../http/errors";
import { buildFieldSet, type CustomFieldRow } from "./fields";
import { checkRule, compileFilter, parseFilter, ruleProblem } from "./filters";
import { contactType } from "./types/contact";

const field = (kind: FieldKind, label = "Field") => ({ key: "field", label, kind });
const rule = (operator: FilterRule["operator"], value?: FilterRule["value"]): FilterRule => ({
  field: "field",
  operator,
  ...(value === undefined ? {} : { value }),
});

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(422);
    return (error as AppError).message;
  }
  throw new Error("expected a validation error");
}

const customRow = (
  key: string,
  type: CustomFieldRow["type"],
  extra: Partial<CustomFieldRow> = {},
): CustomFieldRow => ({
  id: `00000000-0000-4000-8000-00000000000${key.length}`,
  entityType: "contact",
  key,
  label: key,
  description: null,
  type,
  options: [],
  validation: {},
  isRequired: false,
  isFilterable: true,
  isSearchable: false,
  isVisibleInTable: false,
  isArchived: false,
  groupId: null,
  displayOrder: 0,
  createdBy: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
});

const set = buildFieldSet(contactType, [
  customRow("score", "number"),
  customRow("topics", "multi_select"),
  customRow("old", "text", { isArchived: true }),
]);
const env = { principal: systemPrincipal(), timeZone: "Europe/Lisbon", currency: "EUR" };
const dialect = new PgDialect();
const render = (state: FilterState) => dialect.sqlToQuery(compileFilter(set, state, env)!);
const single = (
  fieldKey: string,
  operator: FilterRule["operator"],
  value?: FilterRule["value"],
): FilterState => ({
  connector: "and",
  groups: [
    { connector: "and", rules: [{ field: fieldKey, operator, ...(value === undefined ? {} : { value }) }] },
  ],
});

describe("checkRule", () => {
  it("has an operator list for every field kind", () => {
    for (const kind of FIELD_KINDS) expect(FILTER_OPERATORS_BY_KIND[kind].length).toBeGreaterThan(0);
  });

  it("rejects operators the kind does not support", () => {
    expect(messageOf(() => checkRule(field("text", "Email"), rule("gt", "a")))).toBe(
      `Email can't be filtered with "gt"`,
    );
    expect(messageOf(() => checkRule(field("boolean"), rule("equals", true)))).toContain("can't be filtered");
    expect(messageOf(() => checkRule(field("tags"), rule("contains", "a")))).toContain("can't be filtered");
  });

  it("normalizes and checks values per kind", () => {
    expect(checkRule(field("number"), rule("gt", "12.5")).value).toBe(12.5);
    expect(messageOf(() => checkRule(field("number", "Amount"), rule("equals", "abc")))).toBe(
      "Amount needs a number",
    );
    expect(checkRule(field("text"), rule("contains", "  hello ")).value).toBe("hello");
    expect(messageOf(() => checkRule(field("text", "Name"), rule("equals", "  ")))).toBe(
      "Name needs a value",
    );
    expect(checkRule(field("date"), rule("equals", "2026-02-28")).value).toBe("2026-02-28");
    expect(messageOf(() => checkRule(field("date", "Due"), rule("equals", "2026-02-30")))).toBe(
      "Due needs a date (YYYY-MM-DD)",
    );
    expect(checkRule(field("datetime"), rule("gte", "2026-02-28T10:00:00+01:00")).value).toBe(
      "2026-02-28T10:00:00+01:00",
    );
    expect(messageOf(() => checkRule(field("datetime"), rule("gte", "2026-02-28T10:00")))).toContain(
      "time zone offset",
    );
    expect(checkRule(field("date"), rule("between", ["2026-01-01", "2026-01-31"])).range).toEqual([
      "2026-01-01",
      "2026-01-31",
    ]);
    expect(messageOf(() => checkRule(field("number", "N"), rule("between", [5, 1])))).toBe(
      "N: the range starts after it ends",
    );
    expect(messageOf(() => checkRule(field("number", "N"), rule("between", 5)))).toBe(
      "N needs two values: from and to",
    );
    expect(checkRule(field("date"), rule("in_last_days", "7")).days).toBe(7);
    expect(messageOf(() => checkRule(field("date", "D"), rule("in_next_days", 1.5)))).toContain(
      "whole number of days",
    );
    expect(checkRule(field("select"), rule("in", "a")).values).toEqual(["a"]);
    expect(messageOf(() => checkRule(field("tags", "Tags"), rule("in", [])))).toBe(
      "Choose at least one value for Tags",
    );
  });

  it("checks ids of people, teams and related records", () => {
    const id = "6f1c1f4e-8d4b-4c58-9a59-2f0e4d1a7b10";
    expect(checkRule(field("user"), rule("in", [id.toUpperCase()])).values).toEqual([id]);
    expect(messageOf(() => checkRule(field("team", "Team"), rule("equals", "sales")))).toBe(
      `Team needs ids, not "sales"`,
    );
    expect(checkRule(field("relation"), rule("contains", "found")).value).toBe("found");
  });

  it("reads actor values as kind, id, or both", () => {
    expect(checkRule(field("actor"), rule("equals", { kind: "user", id: "abc" })).actors).toEqual([
      { kind: "user", id: "abc" },
    ]);
    expect(checkRule(field("actor"), rule("equals", { kind: "import" })).actors).toEqual([
      { kind: "import" },
    ]);
    expect(checkRule(field("actor"), rule("in", ["public_form", "abc"])).actors).toEqual([
      { kind: "public_form" },
      { id: "abc" },
    ]);
    expect(messageOf(() => checkRule(field("actor", "Created by"), rule("equals", 5)))).toBe(
      "Created by needs an actor kind and optionally an id",
    );
  });

  it("explains why a rule would fail on another kind", () => {
    expect(ruleProblem(field("number", "Nick"), { field: "x", operator: "contains", value: "a" })).toBe(
      `Nick can't be filtered with "contains"`,
    );
    expect(ruleProblem(field("textarea"), { field: "x", operator: "contains", value: "a" })).toBeNull();
  });
});

describe("compileFilter", () => {
  it("returns no condition for an empty state", () => {
    expect(compileFilter(set, { connector: "and", groups: [] }, env)).toBeUndefined();
  });

  it("rejects unknown fields", () => {
    expect(messageOf(() => compileFilter(set, single("nope", "is_empty"), env))).toBe(
      "Unknown filter field: nope",
    );
  });

  it("lets negative operators match records without a value", () => {
    const { sql, params } = render(single("jobTitle", "not_equals", "Chair"));
    expect(sql).toContain('not coalesce(lower("contacts"."job_title") = lower($1::text), false)');
    expect(params).toEqual(["Chair"]);
  });

  it("folds case and accents for contains and escapes LIKE wildcards", () => {
    const { sql, params } = render(single("lastName", "contains", "50%_off"));
    expect(sql).toContain(`crm_fold("contacts"."last_name") like '%' || crm_fold($1::text) || '%'`);
    expect(params).toEqual(["50\\%\\_off"]);
  });

  it("reads custom fields with guarded casts", () => {
    const { sql } = render(single("custom.score", "gte", 3));
    expect(sql).toContain("jsonb_typeof");
    expect(sql).toContain("::numeric");
    const multi = render(single("custom.topics", "in", ["a", "b"]));
    expect(multi.sql).toContain("?| $");
    expect(multi.params).toContainEqual(["a", "b"]);
  });

  it("evaluates calendar days in the organization's time zone", () => {
    const { sql, params } = render(single("createdAt", "equals", "2026-03-29"));
    expect(sql).toContain("::timestamp at time zone $");
    expect(params).toContain("Europe/Lisbon");
    expect(params).toContain("2026-03-29");
  });

  it("still filters on archived custom fields", () => {
    expect(render(single("custom.old", "is_empty")).sql).toContain("custom_fields");
  });

  it("joins groups with their connectors", () => {
    const { sql } = render({
      connector: "or",
      groups: [
        {
          connector: "and",
          rules: [
            { field: "email", operator: "is_empty" },
            { field: "phone", operator: "is_empty" },
          ],
        },
        { connector: "and", rules: [{ field: "tags", operator: "in", value: ["VIP"] }] },
      ],
    });
    expect(sql).toMatch(/^\(\(.* and .*\) or \(?exists/);
  });
});

describe("parseFilter", () => {
  it("answers malformed JSON and shapes with a 422", () => {
    expect(messageOf(() => parseFilter("{"))).toBe("The filter parameter is not valid JSON");
    expect(messageOf(() => parseFilter(JSON.stringify({ connector: "and" })))).toBe(
      "The filter parameter has an invalid format",
    );
    expect(parseFilter(undefined)).toEqual({ connector: "and", groups: [] });
  });
});
