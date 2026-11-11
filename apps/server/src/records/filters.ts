import { and, or, sql, type SQL } from "drizzle-orm";
import {
  FILTER_OPERATORS_BY_KIND,
  MAX_FILTER_DAYS,
  VALUELESS_OPERATORS,
  actorFilterValueSchema,
  parseFilterParam,
  type FilterOperator,
  type FilterRule,
  type FilterState,
} from "@crm/shared/filters";
import { ACTOR_KINDS, type ActorKind } from "@crm/shared/attribution";
import { isCalendarDate } from "@crm/shared/custom-fields";
import { validationError } from "../http/errors";
import type { RecordTypeDefinition, SqlEnv } from "./definition";
import { customKeyOf, type FieldSet, type ResolvedField } from "./fields";
import { customJson, param, relationSome, scalarSql } from "./sql";

/**
 * The filter compiler: checks each rule against its field (operator and
 * value) and turns a FilterState into one SQL condition on the record table.
 *
 * Semantics (docs/records.md): text comparisons ignore case, `contains` and
 * `starts_with` also ignore accents; negative operators (`not_equals`,
 * `not_contains`, `not_in`) also match records without a value; calendar
 * days are days in the organization's time zone.
 */

/** A 422 whose message names the problem; the list UI shows it as is. */
export function filterError(message: string) {
  return validationError({ filter: [message] }, message);
}

/** Parses the `filter` query parameter (JSON FilterState); 422 when malformed. */
export function parseFilter(raw: string | undefined | null): FilterState {
  try {
    return parseFilterParam(raw);
  } catch (error) {
    throw filterError(error instanceof Error ? error.message : "The filter is invalid");
  }
}

/** One actor to match: a kind, an id, or both (`id: null` = actors of the kind without id). */
export type ActorMatch = { kind?: ActorKind; id?: string | null };

/** A rule whose value fits its field, normalized for SQL. */
export type CheckedRule = {
  field: string;
  operator: FilterOperator;
  value?: string | number;
  values?: string[];
  range?: [string | number, string | number];
  days?: number;
  actors?: ActorMatch[];
};

export type RuleField = Pick<ResolvedField, "key" | "label" | "kind">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/i;

const TEXT_KINDS = new Set(["text", "textarea", "email", "phone", "url"]);
const ID_KINDS = new Set(["user", "team", "relation"]);

const isInstant = (value: string) => INSTANT.test(value) && !Number.isNaN(Date.parse(value));

function scalarOf(value: unknown): string | number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return undefined;
}

/** Checks one rule against its field. Throws a readable 422. */
export function checkRule(field: RuleField, rule: FilterRule): CheckedRule {
  const { label, kind } = field;
  const operator = rule.operator;
  if (!FILTER_OPERATORS_BY_KIND[kind].includes(operator)) {
    throw filterError(`${label} can't be filtered with "${operator.replaceAll("_", " ")}"`);
  }
  const checked: CheckedRule = { field: rule.field, operator };
  if (VALUELESS_OPERATORS.includes(operator)) return checked;
  const value = rule.value;

  const asText = (input: unknown): string => {
    const scalar = scalarOf(input);
    if (scalar === undefined) throw filterError(`${label} needs a value`);
    return String(scalar);
  };
  const asId = (input: unknown): string => {
    const text = asText(input);
    if (!UUID.test(text)) throw filterError(`${label} needs ids, not "${text}"`);
    return text.toLowerCase();
  };
  const asNumber = (input: unknown): number => {
    const scalar = scalarOf(input);
    const number = typeof scalar === "string" ? Number(scalar) : scalar;
    if (number === undefined || !Number.isFinite(number)) throw filterError(`${label} needs a number`);
    return number;
  };
  const asDate = (input: unknown): string => {
    const text = scalarOf(input);
    if (typeof text !== "string" || !isCalendarDate(text)) {
      throw filterError(`${label} needs a date (YYYY-MM-DD)`);
    }
    return text;
  };
  const asDateOrInstant = (input: unknown): string => {
    const text = scalarOf(input);
    if (typeof text === "string" && (isCalendarDate(text) || isInstant(text))) return text;
    throw filterError(`${label} needs a date (YYYY-MM-DD) or a time with a time zone offset`);
  };
  const ordered = (input: unknown): string | number => {
    if (kind === "number" || kind === "currency") return asNumber(input);
    if (kind === "date") return asDate(input);
    return asDateOrInstant(input);
  };
  const single = (input: unknown): string | number => {
    if (ID_KINDS.has(kind) && operator !== "contains" && operator !== "not_contains") return asId(input);
    if (kind === "number" || kind === "currency" || kind === "date" || kind === "datetime") {
      return ordered(input);
    }
    return asText(input);
  };

  switch (operator) {
    case "in":
    case "not_in": {
      const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
      if (list.length === 0) throw filterError(`Choose at least one value for ${label}`);
      if (kind === "actor") {
        checked.actors = list.map((item) => actorMatch(label, item));
        return checked;
      }
      checked.values = list.map((item) => (ID_KINDS.has(kind) ? asId(item) : asText(item)));
      return checked;
    }
    case "between": {
      if (!Array.isArray(value) || value.length !== 2) {
        throw filterError(`${label} needs two values: from and to`);
      }
      const from = ordered(value[0]);
      const to = ordered(value[1]);
      if (startsAfterEnd(from, to)) throw filterError(`${label}: the range starts after it ends`);
      checked.range = [from, to];
      return checked;
    }
    case "in_last_days":
    case "in_next_days": {
      const days = scalarOf(value) === undefined ? Number.NaN : Number(scalarOf(value));
      if (!Number.isInteger(days) || days < 0 || days > MAX_FILTER_DAYS) {
        throw filterError(`${label} needs a whole number of days from 0 to ${MAX_FILTER_DAYS}`);
      }
      checked.days = days;
      return checked;
    }
    default:
      if (kind === "actor") {
        checked.actors = [actorMatch(label, value)];
        return checked;
      }
      checked.value = single(value);
      return checked;
  }
}

function actorMatch(label: string, input: unknown): ActorMatch {
  if (typeof input === "string" && input.trim() !== "") {
    const text = input.trim();
    return (ACTOR_KINDS as readonly string[]).includes(text) ? { kind: text as ActorKind } : { id: text };
  }
  const parsed = actorFilterValueSchema.safeParse(input);
  if (!parsed.success) throw filterError(`${label} needs an actor kind and optionally an id`);
  return parsed.data.id === undefined ? { kind: parsed.data.kind } : parsed.data;
}

function startsAfterEnd(from: string | number, to: string | number): boolean {
  if (typeof from === "number" && typeof to === "number") return from > to;
  const start = Date.parse(String(from).length === 10 ? `${from}T00:00:00Z` : String(from));
  const end = Date.parse(String(to).length === 10 ? `${to}T23:59:59.999Z` : String(to));
  return start > end;
}

/** Checks every rule of a state against the fields; returns nothing or throws a readable 422. */
export function checkFilterState(set: FieldSet, state: FilterState): CheckedRule[] {
  return state.groups.flatMap((group) => group.rules.map((rule) => checkRule(fieldFor(set, rule), rule)));
}

/** Why `rule` would fail on a field of `kind`, or null when it runs. */
export function ruleProblem(field: RuleField, rule: FilterRule): string | null {
  try {
    checkRule(field, rule);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "The filter is invalid";
  }
}

function fieldFor(set: FieldSet, rule: FilterRule): ResolvedField {
  const field = set.byKey.get(rule.field);
  if (!field) throw filterError(`Unknown filter field: ${rule.field}`);
  return field;
}

// ── SQL ──────────────────────────────────────────────────────────────────

/** `%` and `_` match literally; the word is folded like search_text. */
function likePattern(value: string, prefixOnly = false): SQL {
  const escaped = value.slice(0, 500).replace(/[\\%_]/g, (match) => `\\${match}`);
  return prefixOnly
    ? sql`crm_fold(${param.text(escaped)}) || '%'`
    : sql`'%' || crm_fold(${param.text(escaped)}) || '%'`;
}

/** Records without a value also match a negative operator. */
const not = (positive: SQL) => sql`not coalesce(${positive}, false)`;

const COMPARATORS = { gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
type Comparator = keyof typeof COMPARATORS;

function emptyText(value: SQL) {
  return sql`(${value} is null or ${value} = '')`;
}

function textRule(value: SQL, rule: CheckedRule, exact: boolean): SQL {
  const equals = (input: string) =>
    exact ? sql`${value} = ${param.text(input)}` : sql`lower(${value}) = lower(${param.text(input)})`;
  const inList = (inputs: string[]) =>
    exact
      ? sql`${value} = any(${param.textArray(inputs)})`
      : sql`lower(${value}) = any(${param.textArray(inputs.map((input) => input.toLowerCase()))})`;
  switch (rule.operator) {
    case "is_empty":
      return emptyText(value);
    case "is_not_empty":
      return sql`not ${emptyText(value)}`;
    case "equals":
      return equals(String(rule.value));
    case "not_equals":
      return not(equals(String(rule.value)));
    case "contains":
      return sql`crm_fold(${value}) like ${likePattern(String(rule.value))}`;
    case "not_contains":
      return not(sql`crm_fold(${value}) like ${likePattern(String(rule.value))}`);
    case "starts_with":
      return sql`crm_fold(${value}) like ${likePattern(String(rule.value), true)}`;
    case "in":
      return inList(rule.values!);
    case "not_in":
      return not(inList(rule.values!));
    default:
      throw filterError(`Unsupported operator ${rule.operator}`);
  }
}

function numberRule(value: SQL, rule: CheckedRule): SQL {
  const number = (input: string | number) => param.numeric(input);
  switch (rule.operator) {
    case "is_empty":
      return sql`${value} is null`;
    case "is_not_empty":
      return sql`${value} is not null`;
    case "equals":
      return sql`${value} = ${number(rule.value!)}`;
    case "not_equals":
      return not(sql`${value} = ${number(rule.value!)}`);
    case "between":
      return sql`${value} between ${number(rule.range![0])} and ${number(rule.range![1])}`;
    default:
      return sql`${value} ${sql.raw(COMPARATORS[rule.operator as Comparator])} ${number(rule.value!)}`;
  }
}

function dateRule(value: SQL, rule: CheckedRule, env: SqlEnv): SQL {
  const today = sql`(now() at time zone ${param.text(env.timeZone)})::date`;
  const date = (input: string | number) => param.date(String(input));
  switch (rule.operator) {
    case "is_empty":
      return sql`${value} is null`;
    case "is_not_empty":
      return sql`${value} is not null`;
    case "equals":
      return sql`${value} = ${date(rule.value!)}`;
    case "not_equals":
      return not(sql`${value} = ${date(rule.value!)}`);
    case "between":
      return sql`${value} between ${date(rule.range![0])} and ${date(rule.range![1])}`;
    case "in_last_days":
      return sql`${value} between ${today} - ${param.int(rule.days!)} and ${today}`;
    case "in_next_days":
      return sql`${value} between ${today} and ${today} + ${param.int(rule.days!)}`;
    default:
      return sql`${value} ${sql.raw(COMPARATORS[rule.operator as Comparator])} ${date(rule.value!)}`;
  }
}

/**
 * Timestamps: a calendar day (YYYY-MM-DD) covers that day in the
 * organization's time zone; a timestamp with offset is an exact instant.
 */
function datetimeRule(value: SQL, rule: CheckedRule, env: SqlEnv): SQL {
  const zone = param.text(env.timeZone);
  const dayStart = (day: SQL) => sql`((${day})::timestamp at time zone ${zone})`;
  const today = sql`(now() at time zone ${zone})::date`;
  const isDay = (input: string | number) => String(input).length === 10;
  const start = (input: string | number) =>
    isDay(input) ? dayStart(param.date(String(input))) : param.timestamptz(String(input));
  const end = (input: string | number) => dayStart(sql`${param.date(String(input))} + 1`);
  switch (rule.operator) {
    case "is_empty":
      return sql`${value} is null`;
    case "is_not_empty":
      return sql`${value} is not null`;
    case "in_last_days":
      return sql`(${value} >= ${dayStart(sql`${today} - ${param.int(rule.days!)}`)} and ${value} < ${dayStart(sql`${today} + 1`)})`;
    case "in_next_days":
      return sql`(${value} >= ${dayStart(today)} and ${value} < ${dayStart(sql`${today} + ${param.int(rule.days! + 1)}`)})`;
    case "between": {
      const [from, to] = rule.range!;
      const upper = isDay(to) ? sql`${value} < ${end(to)}` : sql`${value} <= ${start(to)}`;
      return sql`(${value} >= ${start(from)} and ${upper})`;
    }
    default: {
      const input = rule.value!;
      if (!isDay(input)) {
        if (rule.operator === "equals") return sql`${value} = ${start(input)}`;
        if (rule.operator === "not_equals") return not(sql`${value} = ${start(input)}`);
        return sql`${value} ${sql.raw(COMPARATORS[rule.operator as Comparator])} ${start(input)}`;
      }
      const onDay = sql`(${value} >= ${start(input)} and ${value} < ${end(input)})`;
      switch (rule.operator) {
        case "equals":
          return onDay;
        case "not_equals":
          return not(onDay);
        case "gt":
          return sql`${value} >= ${end(input)}`;
        case "gte":
          return sql`${value} >= ${start(input)}`;
        case "lt":
          return sql`${value} < ${start(input)}`;
        default:
          return sql`${value} < ${end(input)}`;
      }
    }
  }
}

function booleanRule(value: SQL, rule: CheckedRule): SQL {
  switch (rule.operator) {
    case "is_true":
      return sql`${value} is true`;
    case "is_false":
      return sql`${value} is false`;
    case "is_empty":
      return sql`${value} is null`;
    default:
      return sql`${value} is not null`;
  }
}

/** text[] columns: tags (whole names, case-insensitive) and text lists (e.g. additional emails). */
function arrayRule(value: SQL, rule: CheckedRule): SQL {
  const empty = sql`coalesce(cardinality(${value}), 0) = 0`;
  const some = (condition: SQL) => sql`exists (select 1 from unnest(${value}) as item(v) where ${condition})`;
  const anyOf = (inputs: string[]) =>
    some(sql`lower(item.v) = any(${param.textArray(inputs.map((input) => input.toLowerCase()))})`);
  switch (rule.operator) {
    case "is_empty":
      return empty;
    case "is_not_empty":
      return sql`not ${empty}`;
    case "in":
      return anyOf(rule.values!);
    case "not_in":
      return not(anyOf(rule.values!));
    case "equals":
      return anyOf([String(rule.value)]);
    case "not_equals":
      return not(anyOf([String(rule.value)]));
    case "contains":
      return some(sql`crm_fold(item.v) like ${likePattern(String(rule.value))}`);
    case "not_contains":
      return not(some(sql`crm_fold(item.v) like ${likePattern(String(rule.value))}`));
    default:
      throw filterError(`Unsupported operator ${rule.operator}`);
  }
}

/** Custom multi-select values: a JSON array of option values. */
function jsonArrayRule(json: SQL, rule: CheckedRule): SQL {
  const empty = sql`(case when jsonb_typeof(${json}) = 'array' then jsonb_array_length(${json}) = 0 else ${json} is null or ${json} in ('null'::jsonb, '""'::jsonb) end)`;
  const anyOf = (inputs: string[]) => sql`(${json} ?| ${param.textArray(inputs)})`;
  switch (rule.operator) {
    case "is_empty":
      return empty;
    case "is_not_empty":
      return sql`not ${empty}`;
    case "in":
      return anyOf(rule.values!);
    case "not_in":
      return not(anyOf(rule.values!));
    default:
      throw filterError(`Unsupported operator ${rule.operator}`);
  }
}

function idRule(value: SQL, rule: CheckedRule): SQL {
  switch (rule.operator) {
    case "is_empty":
      return sql`${value} is null`;
    case "is_not_empty":
      return sql`${value} is not null`;
    case "equals":
      return sql`${value} = ${param.uuid(String(rule.value))}`;
    case "not_equals":
      return not(sql`${value} = ${param.uuid(String(rule.value))}`);
    case "in":
      return sql`${value} = any(${param.uuidArray(rule.values!)})`;
    case "not_in":
      return not(sql`${value} = any(${param.uuidArray(rule.values!)})`);
    default:
      throw filterError(`Unsupported operator ${rule.operator}`);
  }
}

function actorRule(columns: { kind: SQL; id: SQL }, rule: CheckedRule): SQL {
  const matches = rule.actors!.map((actor) => {
    const parts: SQL[] = [];
    if (actor.kind) parts.push(sql`${columns.kind} = ${param.text(actor.kind)}`);
    if (actor.id === null) parts.push(sql`${columns.id} is null`);
    else if (actor.id !== undefined) parts.push(sql`${columns.id} = ${param.text(actor.id)}`);
    return and(...parts)!;
  });
  const positive = or(...matches)!;
  return rule.operator === "not_equals" || rule.operator === "not_in" ? not(positive) : positive;
}

function relationRule(field: ResolvedField, rule: CheckedRule, env: SqlEnv) {
  const core = field.core;
  if (core?.kind !== "relation") throw filterError(`${field.label} can't be filtered`);
  const some = (condition?: SQL) => relationSome(core.relation, env, condition);
  switch (rule.operator) {
    case "is_empty":
      return sql`not ${some()}`;
    case "is_not_empty":
      return some();
    case "equals":
      return some(sql`r.id = ${param.uuid(String(rule.value))}`);
    case "not_equals":
      return sql`not ${some(sql`r.id = ${param.uuid(String(rule.value))}`)}`;
    case "in":
      return some(sql`r.id = any(${param.uuidArray(rule.values!)})`);
    case "not_in":
      return sql`not ${some(sql`r.id = any(${param.uuidArray(rule.values!)})`)}`;
    case "contains":
      return some(sql`crm_fold(${core.relation.label}) like ${likePattern(String(rule.value))}`);
    case "not_contains":
      return sql`not ${some(sql`crm_fold(${core.relation.label}) like ${likePattern(String(rule.value))}`)}`;
    default:
      throw filterError(`Unsupported operator ${rule.operator}`);
  }
}

/** SQL of one checked rule. */
export function ruleSql(
  definition: RecordTypeDefinition,
  field: ResolvedField,
  rule: CheckedRule,
  env: SqlEnv,
): SQL {
  const core = field.core;
  if (core?.kind === "user" || core?.kind === "team") return idRule(sql`${core.sql}`, rule);
  if (core?.kind === "actor") {
    return actorRule({ kind: sql`${core.actor.kind}`, id: sql`${core.actor.id}` }, rule);
  }
  if (core?.kind === "relation") return relationRule(field, rule, env);
  if (field.kind === "multi_select") {
    return jsonArrayRule(customJson(definition, customKeyOf(field.key) ?? field.key), rule);
  }
  const value = scalarSql(definition, field);
  switch (field.kind) {
    case "tags":
    case "text_list":
      return arrayRule(value, rule);
    case "number":
    case "currency":
      return numberRule(value, rule);
    case "date":
      return dateRule(value, rule, env);
    case "datetime":
      return datetimeRule(value, rule, env);
    case "boolean":
      return booleanRule(value, rule);
    case "select":
      return textRule(value, rule, true);
    default:
      if (TEXT_KINDS.has(field.kind)) return textRule(value, rule, false);
      throw filterError(`${field.label} can't be filtered`);
  }
}

/**
 * The SQL condition of a filter state on the type's table (undefined when it
 * has no rules). Rules on archived custom fields still run, so saved views
 * and segments keep working. Throws a readable 422 for invalid rules.
 */
export function compileFilter(set: FieldSet, state: FilterState, env: SqlEnv): SQL | undefined {
  const groups = state.groups.map((group) => {
    const rules = group.rules.map((rule) => {
      const field = fieldFor(set, rule);
      return ruleSql(set.definition, field, checkRule(field, rule), env);
    });
    return group.connector === "and" ? and(...rules)! : or(...rules)!;
  });
  if (groups.length === 0) return undefined;
  return state.connector === "and" ? and(...groups) : or(...groups);
}
