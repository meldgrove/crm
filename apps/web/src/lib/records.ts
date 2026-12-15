import { z } from "zod";
import {
  EMPTY_FILTER,
  MAX_FILTER_DAYS,
  VALUELESS_OPERATORS,
  actorFilterValueSchema,
  filterStateSchema,
  operatorsForKind as sharedOperatorsForKind,
  ruleCount,
  type FilterGroup,
  type FilterOperator,
  type FilterRule,
  type FilterState,
} from "@crm/shared/filters";
import { RECORD_PATHS, type RecordType } from "@crm/shared/entities";
import type { FieldDescriptor, FieldKind, RecordListQuery } from "@crm/shared/api/records";
import type { SavedView } from "@crm/shared/api/views";
import type { SearchType } from "@crm/shared/api/search";
import { isCalendarDate } from "@crm/shared/custom-fields";
import { hasFullYear } from "@crm/shared/dates";
import { ApiError, apiUrl } from "@/lib/api";

/**
 * Pure helpers behind record lists, filters, inline editing and record
 * pages: query keys, list URL state, filter rules per field kind, patch
 * bodies, and date-time conversion in the person's time zone.
 */

// ── Query keys ──────────────────────────────────────────────────────────

/**
 * Keep a cached editor mounted on a transient refetch failure, but honor lost
 * access. An ended session (401) is handled for the whole app, see `lib/unsaved.ts`.
 */
export function recordUnavailable(error: unknown) {
  return error instanceof ApiError && [403, 404].includes(error.status);
}

/**
 * Whether an error page has to replace the content: nothing was loaded yet, or
 * the record is gone or no longer readable. A failed background read (a
 * restart, no network after waking up) keeps the content, as an editor with
 * unsaved text may be open in it.
 */
export function loadFailed<Query extends { data: unknown; error: unknown }>(
  query: Query,
): query is Query & { data: undefined } {
  return query.data === undefined || recordUnavailable(query.error);
}

/** Query keys of record data. Lists and details start with the module path (`contacts`). */
export const recordKeys = {
  all: (type: RecordType) => [RECORD_PATHS[type]] as const,
  lists: (type: RecordType) => [RECORD_PATHS[type], "list"] as const,
  list: (type: RecordType, query: unknown) => [RECORD_PATHS[type], "list", query] as const,
  detail: (type: RecordType, id: string) => [RECORD_PATHS[type], "detail", id] as const,
  fields: (type: RecordType) => ["metadata", type, "fields"] as const,
  views: (type: RecordType) => ["views", type] as const,
  sharing: (type: string, id: string) => ["sharing", type, id] as const,
};

/** The web app path of a record (also its API path below /api/v1). */
export function recordPath(type: RecordType | SearchType, id: string): string {
  const base = type === "segment" ? "segments" : RECORD_PATHS[type];
  return `/${base}/${id}`;
}

/** Items of a list response, whether the API returns an array or `{ items }`. */
export function itemsOf<T>(data: unknown, ...keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") {
    for (const key of ["items", ...keys]) {
      const value = (data as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value as T[];
    }
  }
  return [];
}

// ── Fields ──────────────────────────────────────────────────────────────

export const CUSTOM_PREFIX = "custom.";

export function isCustomKey(key: string): boolean {
  return key.startsWith(CUSTOM_PREFIX);
}

/** `custom.region` → `region`; core keys stay as they are. */
export function customKeyOf(key: string): string {
  return isCustomKey(key) ? key.slice(CUSTOM_PREFIX.length) : key;
}

/** The record's name or title field. */
export function primaryField(fields: FieldDescriptor[]): FieldDescriptor | undefined {
  return fields.find((field) => field.primary) ?? fields[0];
}

/** Kinds a person can edit in a list cell or an inline property. */
export const INLINE_EDIT_KINDS: readonly FieldKind[] = [
  "text",
  "textarea",
  "number",
  "currency",
  "date",
  "datetime",
  "select",
  "multi_select",
  "boolean",
  "email",
  "phone",
  "url",
  "tags",
  "user",
  "team",
];

export type Ref = { id: string; label: string };

export function isRef(value: unknown): value is Ref {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as Ref).id === "string" &&
    typeof (value as Ref).label === "string"
  );
}

/** Empty for display and saving: null, "", [] . */
export function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Two values are the same for saving purposes (refs compare by id). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  if (isRef(a) || isRef(b)) return isRef(a) && isRef(b) && a.id === b.id;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A value as the API expects it: refs become ids, empty strings become null. */
export function toApiValue(kind: FieldKind, value: unknown): unknown {
  if (kind === "user" || kind === "team" || kind === "relation") return isRef(value) ? value.id : null;
  if (kind === "multi_select" || kind === "tags" || kind === "text_list")
    return Array.isArray(value) ? value : [];
  if (typeof value === "string" && value.trim() === "") return null;
  return value ?? null;
}

/** The PATCH body that changes one field of a record. */
export function patchBodyFor(
  field: Pick<FieldDescriptor, "key" | "kind" | "source">,
  value: unknown,
  version: number,
) {
  const apiValue = toApiValue(field.kind, value);
  if (field.source === "custom" || isCustomKey(field.key)) {
    return { version, customFields: { [customKeyOf(field.key)]: apiValue } };
  }
  return { version, [field.key]: apiValue };
}

/**
 * Field values of a record's detail representation, keyed like the field
 * catalog: `owner` → `ownerId`, `team` → `teamId`, custom fields → `custom.<key>`.
 */
export function detailValues(record: Record<string, unknown>): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "customFields" && value && typeof value === "object") {
      for (const [custom, customValue] of Object.entries(value)) values[CUSTOM_PREFIX + custom] = customValue;
    } else if (key === "owner") {
      values.ownerId = value;
      values.owner = value;
    } else if (key === "team") {
      values.teamId = value;
      values.team = value;
    } else {
      values[key] = value;
    }
  }
  return values;
}

// ── Filters ─────────────────────────────────────────────────────────────

/**
 * The operators the filter builder offers for a field kind, the default
 * first: the server's list (`@crm/shared/filters`). Actor rules match one
 * kind of actor or one actor (`equals` / `not_equals`).
 */
export function operatorsForKind(kind: FieldKind): FilterOperator[] {
  const operators = [...sharedOperatorsForKind(kind)];
  return kind === "actor"
    ? operators.filter((operator) => operator === "equals" || operator === "not_equals")
    : operators;
}

/** How a rule's value is entered. */
export type FilterValueInput =
  | "none"
  | "text"
  | "text_values"
  | "number"
  | "number_range"
  | "date"
  | "date_range"
  | "days"
  | "option"
  | "options"
  | "tags"
  | "principal"
  | "principals"
  | "record"
  | "records"
  | "actor";

const LIST_OPERATORS: readonly FilterOperator[] = ["in", "not_in"];

export function valueInputFor(kind: FieldKind, operator: FilterOperator): FilterValueInput {
  if (VALUELESS_OPERATORS.includes(operator)) return "none";
  if (operator === "in_last_days" || operator === "in_next_days") return "days";
  const list = LIST_OPERATORS.includes(operator);
  switch (kind) {
    case "number":
    case "currency":
      return operator === "between" ? "number_range" : "number";
    case "date":
    case "datetime":
      return operator === "between" ? "date_range" : "date";
    case "select":
      return list ? "options" : "option";
    case "multi_select":
      return "options";
    case "tags":
      return "tags";
    case "user":
    case "team":
      return list ? "principals" : "principal";
    case "relation":
      if (operator === "contains" || operator === "not_contains") return "text";
      return list ? "records" : "record";
    case "actor":
      return "actor";
    case "text_list":
      return "text";
    default:
      return list ? "text_values" : "text";
  }
}

function emptyValueFor(input: FilterValueInput): FilterRule["value"] {
  switch (input) {
    case "none":
      return undefined;
    case "options":
    case "principals":
    case "records":
    case "tags":
    case "text_values":
      return [];
    case "number_range":
    case "date_range":
      return ["", ""];
    case "actor":
      return { kind: "user" };
    default:
      return "";
  }
}

/** A new rule for a field: its default operator and an empty value. */
export function newRule(field: Pick<FieldDescriptor, "key" | "kind">): FilterRule {
  const operator = operatorsForKind(field.kind)[0]!;
  return withOperator({ field: field.key, operator }, field.kind, operator);
}

/** Changes a rule's operator, keeping the value when it is entered the same way. */
export function withOperator(rule: FilterRule, kind: FieldKind, operator: FilterOperator): FilterRule {
  const before = valueInputFor(kind, rule.operator);
  const after = valueInputFor(kind, operator);
  if (after === "none") return { field: rule.field, operator };
  if (before === after && rule.value !== undefined) return { field: rule.field, operator, value: rule.value };
  return { field: rule.field, operator, value: emptyValueFor(after) };
}

function filledScalar(value: unknown): value is string | number {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && value.trim() !== "";
}

/** Inputs report numbers; text comes from saved filters and links, written as the API expects it. */
function asNumber(value: unknown): number | undefined {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : undefined;
}

/** A whole date; a two-digit year ("0026") is still being typed. */
function isEnteredDate(value: unknown): value is string {
  return typeof value === "string" && isCalendarDate(value) && hasFullYear(value);
}

function stringsOf(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return items.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

/**
 * The rule as the API expects it, or null while it is incomplete
 * (no value yet, an invalid number, half a range).
 */
export function completeRule(rule: FilterRule, kind: FieldKind): FilterRule | null {
  const input = valueInputFor(kind, rule.operator);
  const { field, operator, value } = rule;
  switch (input) {
    case "none":
      return { field, operator };
    case "options":
    case "tags":
    case "principals":
    case "records":
    case "text_values": {
      const items = stringsOf(value);
      return items.length ? { field, operator, value: items } : null;
    }
    case "option":
    case "principal":
    case "record": {
      const [first] = stringsOf(value);
      return first ? { field, operator, value: first } : null;
    }
    case "number": {
      const number = asNumber(value);
      return number === undefined ? null : { field, operator, value: number };
    }
    case "days": {
      const number = asNumber(value);
      return number === undefined || number < 0 || number > MAX_FILTER_DAYS || !Number.isInteger(number)
        ? null
        : { field, operator, value: number };
    }
    case "number_range": {
      if (!Array.isArray(value) || value.length !== 2) return null;
      const from = asNumber(value[0]);
      const to = asNumber(value[1]);
      return from === undefined || to === undefined ? null : { field, operator, value: [from, to] };
    }
    case "date": {
      return isEnteredDate(value) ? { field, operator, value } : null;
    }
    case "date_range": {
      if (!Array.isArray(value) || value.length !== 2) return null;
      const [from, to] = value;
      return isEnteredDate(from) && isEnteredDate(to) ? { field, operator, value: [from, to] } : null;
    }
    case "actor": {
      const parsed = actorFilterValueSchema.safeParse(value);
      if (!parsed.success) return null;
      const { kind: actorKind, id } = parsed.data;
      return { field, operator, value: id ? { kind: actorKind, id } : { kind: actorKind } };
    }
    default:
      return filledScalar(value) ? { field, operator, value: String(value).trim() } : null;
  }
}

/**
 * The filter to apply: incomplete rules and empty groups dropped, values
 * typed for their kind. Rules on unknown fields are kept as they are, so a
 * saved filter on a field the person cannot see survives an edit.
 */
export function cleanFilter(
  state: FilterState,
  fields: Pick<FieldDescriptor, "key" | "kind">[],
): FilterState {
  const kinds = new Map(fields.map((field) => [field.key, field.kind]));
  const groups: FilterGroup[] = [];
  for (const group of state.groups) {
    const rules: FilterRule[] = [];
    for (const rule of group.rules) {
      const kind = kinds.get(rule.field);
      const complete = kind ? completeRule(rule, kind) : rule;
      if (complete) rules.push(complete);
    }
    if (rules.length) groups.push({ connector: group.connector, rules });
  }
  return { connector: state.connector, groups };
}

/**
 * Whether `cleanFilter` would drop a rule. Fine for a list, whose filter only
 * narrows the view; where a filter decides who belongs to a segment or gets a
 * mailing, a dropped rule would let in more people than the screen says.
 */
export function hasUnfinishedRule(
  state: FilterState,
  fields: Pick<FieldDescriptor, "key" | "kind">[],
): boolean {
  return ruleCount(cleanFilter(state, fields)) < ruleCount(state);
}

export { EMPTY_FILTER, ruleCount };

// ── List URL state ──────────────────────────────────────────────────────

export const PAGE_SIZES = [25, 50, 100, 200] as const;
export const DEFAULT_PAGE_SIZE = 50;
export const ALL_RECORDS_VIEW = "all";

/** Column widths in pixels. */
export const MIN_COLUMN_WIDTH = 80;
export const MAX_COLUMN_WIDTH = 640;
export const DEFAULT_COLUMN_WIDTH = 180;
export const PRIMARY_COLUMN_WIDTH = 240;
export const WIDTH_PRESETS = { narrow: 120, medium: 200, wide: 320 } as const;
export type WidthPreset = keyof typeof WIDTH_PRESETS;

export type ColumnSetting = { key: string; width?: number };

/**
 * The search params of a record list. Everything is optional: a missing
 * param falls back to the selected saved view, then to the list defaults.
 * `view` is a saved view id or `all` (no view, and no personal default).
 */
export type ListSearch = {
  q?: string;
  filter?: FilterState;
  sort?: string;
  direction?: "asc" | "desc";
  page?: number;
  pageSize?: number;
  /** Comma-separated field keys with an optional width: `name,email:240`. */
  columns?: string;
  view?: string;
  preview?: string;
};

/** Params that describe what the list shows (all but `preview`). */
export const LIST_PARAMS = [
  "q",
  "filter",
  "sort",
  "direction",
  "page",
  "pageSize",
  "columns",
  "view",
] as const;

const FIELD_KEY = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)?$/;

function jsonIfString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function clampWidth(width: number): number {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
}

/** Parses `name,email:240` into column settings: unknown syntax dropped, keys unique. */
export function parseColumns(param: string | undefined): ColumnSetting[] {
  if (!param) return [];
  const seen = new Set<string>();
  const columns: ColumnSetting[] = [];
  for (const part of param.split(",")) {
    const [key = "", width] = part.trim().split(":");
    if (!FIELD_KEY.test(key) || seen.has(key)) continue;
    seen.add(key);
    const number = width === undefined ? undefined : Number(width);
    columns.push(
      number !== undefined && Number.isFinite(number) && number > 0
        ? { key, width: clampWidth(number) }
        : { key },
    );
  }
  return columns;
}

export function formatColumns(columns: ColumnSetting[]): string {
  return columns.map((column) => (column.width ? `${column.key}:${column.width}` : column.key)).join(",");
}

const stringParam = z.union([z.string(), z.number(), z.boolean()]).transform((value) => String(value).trim());

const listParamSchemas = {
  q: stringParam.pipe(z.string().min(1).max(200)),
  filter: z.preprocess(jsonIfString, filterStateSchema),
  sort: stringParam.pipe(z.string().max(200).regex(FIELD_KEY)),
  direction: z.enum(["asc", "desc"]),
  page: z.coerce.number().int().min(1).max(100_000),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value) => (PAGE_SIZES as readonly number[]).includes(value)),
  columns: stringParam
    .pipe(z.string().max(4000))
    .transform((value) => formatColumns(parseColumns(value)) || undefined),
  view: z.union([z.literal(ALL_RECORDS_VIEW), z.uuid()]),
  preview: z.uuid(),
} satisfies Record<keyof ListSearch, z.ZodType>;

/**
 * Validates list search params (`validateSearch` of list routes). Invalid
 * params are dropped one by one, so a damaged link still opens the list.
 */
export function parseListSearch(raw: Record<string, unknown>): ListSearch {
  const search: ListSearch = {};
  for (const key of Object.keys(listParamSchemas) as (keyof ListSearch)[]) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === "") continue;
    const parsed = listParamSchemas[key].safeParse(raw[key]);
    if (parsed.success && parsed.data !== undefined) (search as Record<string, unknown>)[key] = parsed.data;
  }
  return search;
}

/** True when the URL says what to show, so a personal default view must not apply. */
export function hasExplicitListParams(search: ListSearch): boolean {
  return LIST_PARAMS.some((key) => search[key] !== undefined);
}

/** True when the URL overrides the selected view's settings. */
export function overridesView(search: ListSearch): boolean {
  return (["filter", "sort", "direction", "pageSize", "columns"] as const).some(
    (key) => search[key] !== undefined,
  );
}

/** Drops undefined params and resets the page when what the list shows changes. */
export function nextSearch(
  search: ListSearch,
  patch: Partial<ListSearch>,
  options: { keepPage?: boolean } = {},
) {
  const next: ListSearch = { ...search, ...patch };
  if (!options.keepPage && !("page" in patch)) delete next.page;
  for (const key of Object.keys(next) as (keyof ListSearch)[]) {
    if (next[key] === undefined) delete next[key];
  }
  return next;
}

/** The default columns: the primary field, then the fields shown by default. */
export function defaultColumns(fields: FieldDescriptor[]): ColumnSetting[] {
  const primary = primaryField(fields);
  return [
    ...(primary ? [{ key: primary.key }] : []),
    ...fields
      .filter((field) => field.defaultVisible && field.key !== primary?.key && !field.archived)
      .map((field) => ({ key: field.key })),
  ];
}

/** Known columns only, primary first and always present. */
export function normalizeColumns(columns: ColumnSetting[], fields: FieldDescriptor[]): ColumnSetting[] {
  if (!fields.length) return columns;
  const known = new Set(fields.map((field) => field.key));
  const primary = primaryField(fields);
  const valid = columns.filter((column) => known.has(column.key));
  if (!valid.length) return defaultColumns(fields);
  if (!primary) return valid;
  const primaryColumn = valid.find((column) => column.key === primary.key) ?? { key: primary.key };
  return [primaryColumn, ...valid.filter((column) => column.key !== primary.key)];
}

export function columnWidth(column: ColumnSetting, field: FieldDescriptor | undefined): number {
  return column.width ?? (field?.primary ? PRIMARY_COLUMN_WIDTH : DEFAULT_COLUMN_WIDTH);
}

/** What the list shows: URL params over the saved view over the defaults. */
export type ListState = {
  q: string;
  filter: FilterState;
  sort: string | undefined;
  direction: "asc" | "desc";
  page: number;
  pageSize: number;
  columns: ColumnSetting[];
  viewId: string | undefined;
};

export function resolveListState(search: ListSearch, fields: FieldDescriptor[], view?: SavedView): ListState {
  const settings = view?.settings ?? {};
  const viewPageSize =
    typeof settings.pageSize === "number" && (PAGE_SIZES as readonly number[]).includes(settings.pageSize)
      ? settings.pageSize
      : undefined;
  const columns = search.columns !== undefined ? parseColumns(search.columns) : (view?.columns ?? []);
  return {
    q: search.q ?? "",
    filter: search.filter ?? view?.filters ?? EMPTY_FILTER,
    sort: search.sort ?? view?.sort?.field,
    direction: search.direction ?? view?.sort?.direction ?? "asc",
    page: search.page ?? 1,
    pageSize: search.pageSize ?? viewPageSize ?? DEFAULT_PAGE_SIZE,
    columns: normalizeColumns(columns, fields),
    viewId: search.view === ALL_RECORDS_VIEW ? undefined : search.view,
  };
}

/** Query params of `GET /<records>` for a list state. */
export function listQueryParams(state: ListState, extra: { ids?: string[] } = {}): Partial<RecordListQuery> {
  return {
    page: state.page,
    pageSize: state.pageSize,
    ...(state.q ? { q: state.q } : {}),
    ...(state.sort ? { sort: state.sort, direction: state.direction } : {}),
    ...(ruleCount(state.filter) ? { filter: JSON.stringify(state.filter) } : {}),
    columns: state.columns.map((column) => column.key).join(","),
    ...(extra.ids?.length ? { ids: extra.ids.join(",") } : {}),
  };
}

/** The saved view body for the current list state (the search box is not part of a view). */
export function viewSettingsFromState(state: ListState) {
  return {
    filters: state.filter,
    columns: state.columns,
    sort: state.sort ? { field: state.sort, direction: state.direction } : null,
    settings: { pageSize: state.pageSize },
  };
}

// ── Date and time in the person's time zone ─────────────────────────────

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
  };
}

function offsetAt(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return asUtc - Math.floor(date.getTime() / 60_000) * 60_000;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** An instant as `YYYY-MM-DDTHH:mm` wall time in a time zone (for datetime-local inputs). */
export function isoToZonedInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const p = zonedParts(date, timeZone);
  return `${String(p.year).padStart(4, "0")}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * Wall time `YYYY-MM-DDTHH:mm` in a time zone as an ISO instant. Null when
 * the input is malformed or the time does not exist (skipped by a clock change).
 */
export function zonedInputToIso(local: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let instant = wall - offsetAt(new Date(wall), timeZone);
  instant = wall - offsetAt(new Date(instant), timeZone);
  const result = new Date(instant);
  if (isoToZonedInput(result.toISOString(), timeZone) !== local) return null;
  return result.toISOString();
}

// ── CSV export ──────────────────────────────────────────────────────────

/**
 * A downloaded CSV file with a byte order mark, so spreadsheet programs open
 * it as UTF-8 (`text()` already drops one the server may have sent).
 */
export function csvBlob(text: string): Blob {
  return new Blob([`\uFEFF${text}`], { type: "text/csv;charset=utf-8" });
}

/** Posts an export request and saves the CSV file the server returns. */
export async function downloadExport(type: RecordType, body: unknown): Promise<void> {
  const response = await fetch(apiUrl(`/${RECORD_PATHS[type]}/export`), {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "text/csv, application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let error: { code?: string; message?: string; fields?: Record<string, string[]> } | undefined;
    try {
      error = ((await response.json()) as { error?: typeof error }).error;
    } catch {
      error = undefined;
    }
    throw new ApiError(
      response.status,
      error?.code ?? "internal_error",
      error?.message ?? `Request failed (${response.status})`,
      error?.fields,
    );
  }
  const blob = csvBlob(await response.text());
  const disposition = response.headers.get("content-disposition") ?? "";
  const name =
    /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] ??
    `${RECORD_PATHS[type]}-${new Date().toISOString().slice(0, 10)}.csv`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = decodeURIComponent(name);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
