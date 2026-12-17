import { z } from "zod";
import { ACTOR_KINDS } from "./attribution";
import type { FieldKind } from "./api/records";

/**
 * The filter model of record lists, saved views and dynamic segments. A filter
 * state is groups of rules: rules inside a group are joined with the group's
 * connector, groups with the state's connector.
 */
export const FILTER_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "is_empty",
  "is_not_empty",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "in",
  "not_in",
  "is_true",
  "is_false",
  "in_last_days",
  "in_next_days",
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** Operators that take no value. */
export const VALUELESS_OPERATORS: readonly FilterOperator[] = [
  "is_empty",
  "is_not_empty",
  "is_true",
  "is_false",
];

export const MAX_FILTER_RULES = 100;
export const MAX_FILTER_GROUPS = 20;

/**
 * The value of an `actor` rule (created by, last changed by): a kind alone
 * matches every actor of that kind; a kind and an id matches one actor.
 */
export const actorFilterValueSchema = z
  .object({ kind: z.enum(ACTOR_KINDS), id: z.string().max(200).nullable().optional() })
  .strict();
export type ActorFilterValue = z.infer<typeof actorFilterValueSchema>;

export const filterValueSchema = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(2000)).max(500),
  z.tuple([z.union([z.string(), z.number()]), z.union([z.string(), z.number()])]),
  actorFilterValueSchema,
  z.null(),
]);

export const filterRuleSchema = z
  .object({
    /** A core field key (e.g. `email`) or `custom.<key>` for a custom field. */
    field: z.string().trim().min(1).max(200),
    operator: z.enum(FILTER_OPERATORS),
    value: filterValueSchema.optional(),
  })
  .strict()
  .meta({ id: "FilterRule" });
export type FilterRule = z.infer<typeof filterRuleSchema>;

export const filterGroupSchema = z
  .object({
    connector: z.enum(["and", "or"]),
    rules: z.array(filterRuleSchema).min(1).max(MAX_FILTER_RULES),
  })
  .strict();
export type FilterGroup = z.infer<typeof filterGroupSchema>;

export const filterStateSchema = z
  .object({
    connector: z.enum(["and", "or"]),
    groups: z.array(filterGroupSchema).max(MAX_FILTER_GROUPS),
  })
  .strict()
  // Each rule is a condition the database evaluates per record. The limit per
  // group alone would allow 2,000 of them.
  .refine((state) => ruleCount(state) <= MAX_FILTER_RULES, `At most ${MAX_FILTER_RULES} filter rules`)
  .meta({ id: "FilterState" });
export type FilterState = z.infer<typeof filterStateSchema>;

export const EMPTY_FILTER: FilterState = { connector: "and", groups: [] };

export function ruleCount(state: { groups: { rules: unknown[] }[] }): number {
  return state.groups.reduce((count, group) => count + group.rules.length, 0);
}

/** Parses a `filter` query parameter (JSON). Throws a readable error. */
export function parseFilterParam(param: string | null | undefined): FilterState {
  if (!param) return EMPTY_FILTER;
  let json: unknown;
  try {
    json = JSON.parse(param);
  } catch {
    throw new Error("The filter parameter is not valid JSON");
  }
  const parsed = filterStateSchema.safeParse(json);
  if (!parsed.success) {
    const tooMany = parsed.error.issues.find((issue) => issue.code === "custom");
    throw new Error(tooMany?.message ?? "The filter parameter has an invalid format");
  }
  return parsed.data;
}

/** `in_last_days` / `in_next_days` take a whole number of days up to this. */
export const MAX_FILTER_DAYS = 3650;

const TEXT_OPERATORS = [
  "contains",
  "not_contains",
  "equals",
  "not_equals",
  "starts_with",
  "in",
  "not_in",
  "is_empty",
  "is_not_empty",
] as const satisfies readonly FilterOperator[];
const NUMBER_OPERATORS = [
  "equals",
  "not_equals",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "is_empty",
  "is_not_empty",
] as const satisfies readonly FilterOperator[];
const DATE_OPERATORS = [
  "equals",
  "not_equals",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "in_last_days",
  "in_next_days",
  "is_empty",
  "is_not_empty",
] as const satisfies readonly FilterOperator[];
const PICK_OPERATORS = [
  "in",
  "not_in",
  "equals",
  "not_equals",
  "is_empty",
  "is_not_empty",
] as const satisfies readonly FilterOperator[];

/**
 * The operators the server accepts for each field kind. Values:
 * - text kinds: a string; `in`/`not_in` a list of strings (case-insensitive).
 * - number/currency: a number; `between` a pair `[from, to]`.
 * - date: `YYYY-MM-DD`; datetime: `YYYY-MM-DD` (a calendar day in the
 *   organization's time zone) or an ISO timestamp with offset; `between` a
 *   pair; `in_last_days`/`in_next_days` a number of days.
 * - select/user/team/relation: an option value or id; `in`/`not_in` a list.
 *   Relations also take `contains`/`not_contains` on the related record's name.
 * - multi_select/tags: `in` (has any of) / `not_in` (has none of) a list.
 * - actor: `{ kind, id }` or `{ kind }` (or a list of ids and kinds for `in`).
 * Negative operators (`not_*`) also match records without a value.
 */
export const FILTER_OPERATORS_BY_KIND: Record<FieldKind, readonly FilterOperator[]> = {
  text: TEXT_OPERATORS,
  textarea: TEXT_OPERATORS,
  email: TEXT_OPERATORS,
  phone: TEXT_OPERATORS,
  url: TEXT_OPERATORS,
  number: NUMBER_OPERATORS,
  currency: NUMBER_OPERATORS,
  date: DATE_OPERATORS,
  datetime: DATE_OPERATORS,
  select: PICK_OPERATORS,
  multi_select: ["in", "not_in", "is_empty", "is_not_empty"],
  boolean: ["is_true", "is_false", "is_empty", "is_not_empty"],
  tags: ["in", "not_in", "is_empty", "is_not_empty"],
  text_list: ["contains", "not_contains", "equals", "not_equals", "is_empty", "is_not_empty"],
  user: PICK_OPERATORS,
  team: PICK_OPERATORS,
  relation: [...PICK_OPERATORS, "contains", "not_contains"],
  actor: ["equals", "not_equals", "in", "not_in"],
};

export function operatorsForKind(kind: FieldKind): readonly FilterOperator[] {
  return FILTER_OPERATORS_BY_KIND[kind];
}
