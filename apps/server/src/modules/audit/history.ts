import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { HistoryChange, HistoryEntry, HistoryPage, HistoryValue } from "@crm/shared/api/audit";
import { hasCustomFields, type RecordType } from "@crm/shared/entities";
import { resolvePreferences } from "@crm/shared/preferences";
import type { Locale } from "@crm/shared/locales";
import type { DbOrTx } from "../../db/client";
import {
  apiKeys,
  auditLog,
  contacts,
  customFieldDefinitions,
  deals,
  organizations,
  pipelineStages,
  pipelines,
  teams,
  users,
} from "../../db/schema";
import { requireSuperadmin, type ServiceContext } from "../../core/context";
import { getSettings } from "../../core/settings";
import { badRequest } from "../../http/errors";
import { iso } from "../users/service";
import { camelKey, CORE_FIELDS, HISTORY_TEXT, type FieldFormat, type RefTarget } from "./fields";

const MAX_TEXT = 300;
const MAX_ITEMS = 20;
const EMPTY: HistoryValue = { kind: "empty" };
const HIDDEN: HistoryValue = { kind: "hidden" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Actions whose `changes` are a snapshot of the record rather than `[before, after]` pairs. */
const SNAPSHOT_ACTIONS = new Set(["create", "delete", "restore"]);

const UNAVAILABLE: Record<Locale, string> = { en: "Unavailable record", de: "Nicht verfügbarer Datensatz" };

type Cursor = { t: string; i: string };

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Cursor>;
    if (
      typeof parsed.t === "string" &&
      typeof parsed.i === "string" &&
      UUID.test(parsed.i) &&
      !Number.isNaN(new Date(parsed.t).getTime())
    ) {
      return { t: parsed.t, i: parsed.i };
    }
  } catch {
    // fall through
  }
  throw badRequest("Invalid cursor");
}

function isEmpty(value: unknown): boolean {
  return (
    value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)
  );
}

function bounded(raw: string): HistoryValue {
  const text = raw.trim();
  if (!text) return EMPTY;
  return text.length > MAX_TEXT
    ? { kind: "text", text: `${text.slice(0, MAX_TEXT)}…`, truncated: true }
    : { kind: "text", text, truncated: false };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** Plain text of an HTML fragment, for showing long text and descriptions. */
export function plainText(html: string): string {
  return html
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_match, entity: string) => ENTITIES[entity] ?? "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function textOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return JSON.stringify(raw);
}

function asNumber(raw: unknown): number | null {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : null;
}

function listValue(items: string[]): HistoryValue {
  if (items.length === 0) return EMPTY;
  return {
    kind: "list",
    items: items.slice(0, MAX_ITEMS).map((item) => (item.length > 100 ? `${item.slice(0, 100)}…` : item)),
    more: Math.max(0, items.length - MAX_ITEMS),
  };
}

type Formatted = HistoryValue | { kind: "pending-refs"; target: RefTarget; ids: string[]; multiple: boolean };

type Format =
  | FieldFormat
  | { kind: "options"; multiple: boolean; options: Map<string, string> }
  | { kind: "custom-currency"; currency: string };

/** A raw stored value as a typed history value. References are resolved later. */
function formatValue(raw: unknown, format: Format, locale: Locale, currency: string | null): Formatted {
  if (isEmpty(raw)) return EMPTY;
  switch (format.kind) {
    case "text":
      return bounded(textOf(raw));
    case "longtext":
      return bounded(plainText(textOf(raw)));
    case "number": {
      const value = asNumber(raw);
      return value === null ? bounded(textOf(raw)) : { kind: "number", value };
    }
    case "currency":
    case "custom-currency": {
      const value = asNumber(raw);
      const code = format.kind === "custom-currency" ? format.currency : currency;
      if (value === null) return bounded(textOf(raw));
      return code ? { kind: "currency", value, currency: code } : { kind: "number", value };
    }
    case "boolean":
      return typeof raw === "boolean" ? { kind: "boolean", value: raw } : bounded(textOf(raw));
    case "date": {
      const text = textOf(raw);
      return /^\d{4}-\d{2}-\d{2}/.test(text) ? { kind: "date", value: text.slice(0, 10) } : bounded(text);
    }
    case "datetime": {
      const value = iso(raw);
      return value ? { kind: "datetime", value } : bounded(textOf(raw));
    }
    case "list":
      return Array.isArray(raw) ? listValue(raw.map(textOf)) : bounded(textOf(raw));
    case "enum":
      return bounded(format.options[String(raw)]?.[locale] ?? textOf(raw));
    case "options": {
      const values = Array.isArray(raw) ? raw.map(textOf) : [textOf(raw)];
      const labels = values.map((value) => format.options.get(value) ?? value);
      return format.multiple ? listValue(labels) : bounded(labels[0] ?? "");
    }
    case "ref": {
      const id = textOf(raw);
      return UUID.test(id)
        ? { kind: "pending-refs", target: format.target, ids: [id], multiple: false }
        : bounded(id);
    }
    case "refs": {
      const ids = (Array.isArray(raw) ? raw : [raw]).map(textOf).filter((id) => UUID.test(id));
      return ids.length ? { kind: "pending-refs", target: format.target, ids, multiple: true } : EMPTY;
    }
  }
}

type Definition = typeof customFieldDefinitions.$inferSelect;

function customFormat(definition: Definition, defaultCurrency: string): Format {
  switch (definition.type) {
    case "textarea":
      return { kind: "longtext" };
    case "number":
      return { kind: "number" };
    case "currency":
      return { kind: "custom-currency", currency: defaultCurrency };
    case "date":
      return { kind: "date" };
    case "datetime":
      return { kind: "datetime" };
    case "boolean":
      return { kind: "boolean" };
    case "select":
    case "multi_select":
      return {
        kind: "options",
        multiple: definition.type === "multi_select",
        options: new Map(definition.options.map((option) => [option.value, option.label])),
      };
    default:
      return { kind: "text" };
  }
}

/** `[before, after]` per changed field from an audit entry's `changes`. */
export function changePairs(action: string, changes: Record<string, unknown>): [string, unknown, unknown][] {
  const entries = Object.entries(changes ?? {}).flatMap(([key, value]): [string, unknown][] =>
    key === "customFields" && value && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>).map(([custom, inner]) => [`custom.${custom}`, inner])
      : [[key, value]],
  );
  const isPair = (value: unknown): value is [unknown, unknown] => Array.isArray(value) && value.length === 2;
  if (SNAPSHOT_ACTIONS.has(action)) {
    // Creates may also be logged as a diff from nothing: `[null, value]` everywhere.
    const diffFromNothing =
      entries.length > 0 && entries.every(([, value]) => isPair(value) && (value[0] ?? null) === null);
    if (action === "create") {
      return entries
        .map(([key, value]): [string, unknown, unknown] => [
          key,
          null,
          diffFromNothing ? (value as unknown[])[1] : value,
        ])
        .filter(([, , after]) => !isEmpty(after));
    }
    // Deletions and restores show no field list.
    return [];
  }
  return entries
    .filter(([, value]) => isPair(value))
    .map(([key, value]) => [key, ...(value as [unknown, unknown])]);
}

function currencyPair(change: unknown, fallback: string | null): [string | null, string | null] {
  if (Array.isArray(change) && change.length === 2) {
    return [
      typeof change[0] === "string" ? change[0] : fallback,
      typeof change[1] === "string" ? change[1] : fallback,
    ];
  }
  return typeof change === "string" ? [change, change] : [fallback, fallback];
}

async function resolveRefs(db: DbOrTx, wanted: Map<RefTarget, Set<string>>): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const put = (target: RefTarget, rows: { id: string; label: string | null }[]) => {
    for (const row of rows) labels.set(`${target}:${row.id}`, row.label ?? "");
  };
  for (const [target, set] of wanted) {
    const ids = [...set];
    if (ids.length === 0) continue;
    switch (target) {
      case "user":
        put(
          target,
          await db.select({ id: users.id, label: users.name }).from(users).where(inArray(users.id, ids)),
        );
        break;
      case "team":
        put(
          target,
          await db.select({ id: teams.id, label: teams.name }).from(teams).where(inArray(teams.id, ids)),
        );
        break;
      case "organization":
        put(
          target,
          await db
            .select({ id: organizations.id, label: organizations.name })
            .from(organizations)
            .where(and(inArray(organizations.id, ids), isNull(organizations.deletedAt))),
        );
        break;
      case "contact":
        put(
          target,
          await db
            .select({
              id: contacts.id,
              label: sql<string>`concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})`,
            })
            .from(contacts)
            .where(and(inArray(contacts.id, ids), isNull(contacts.deletedAt))),
        );
        break;
      case "deal":
        put(
          target,
          await db
            .select({ id: deals.id, label: deals.title })
            .from(deals)
            .where(and(inArray(deals.id, ids), isNull(deals.deletedAt))),
        );
        break;
      case "pipeline":
        put(
          target,
          await db
            .select({ id: pipelines.id, label: pipelines.name })
            .from(pipelines)
            .where(inArray(pipelines.id, ids)),
        );
        break;
      case "stage":
        put(
          target,
          await db
            .select({ id: pipelineStages.id, label: pipelineStages.name })
            .from(pipelineStages)
            .where(inArray(pipelineStages.id, ids)),
        );
        break;
    }
  }
  return labels;
}

const actors = alias(users, "history_actors");

/**
 * The change history of one record from the audit log, newest first, with
 * field labels in the reader's language and values ready to format. Internal
 * columns, unknown fields and security events are left out.
 */
export async function getRecordHistory(
  ctx: ServiceContext,
  entityType: RecordType,
  entityId: string,
  query: { cursor?: string; limit?: number },
): Promise<HistoryPage> {
  const admin = requireSuperadmin(ctx);
  const limit = query.limit ?? 30;
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const org = await getSettings(ctx.db);
  const [reader] = await ctx.db
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, admin.id));
  const locale = resolvePreferences(reader?.preferences, {
    locale: org.defaultLocale,
    timeZone: org.defaultTimeZone,
  }).locale;

  const rows = await ctx.db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      changes: auditLog.changes,
      actorKind: auditLog.actorKind,
      actorId: auditLog.actorId,
      actorLabel: auditLog.actorLabel,
      actorName: actors.name,
      apiKeyName: apiKeys.name,
      createdAt: auditLog.createdAt,
      createdAtText: sql<string>`${auditLog.createdAt}::text`,
    })
    .from(auditLog)
    .leftJoin(actors, sql`${auditLog.actorKind} = 'user' and ${actors.id}::text = ${auditLog.actorId}`)
    .leftJoin(apiKeys, sql`${auditLog.actorKind} = 'api_key' and ${apiKeys.id}::text = ${auditLog.actorId}`)
    .where(
      and(
        eq(auditLog.entityType, entityType),
        eq(auditLog.entityId, entityId),
        eq(auditLog.category, "record"),
        cursor
          ? sql`(${auditLog.createdAt}, ${auditLog.id}) < (${cursor.t}::timestamptz, ${cursor.i}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);

  const definitions = hasCustomFields(entityType)
    ? await ctx.db
        .select()
        .from(customFieldDefinitions)
        .where(eq(customFieldDefinitions.entityType, entityType))
    : [];
  const definitionByKey = new Map(definitions.map((definition) => [definition.key, definition]));
  let currency: string | null = null;
  if (entityType === "deal") {
    const [deal] = await ctx.db
      .select({ currency: deals.currency })
      .from(deals)
      .where(eq(deals.id, entityId));
    currency = deal?.currency ?? org.defaultCurrency;
  }
  const coreFields = CORE_FIELDS[entityType];

  type Draft = Omit<HistoryChange, "before" | "after"> & { before: Formatted; after: Formatted };
  const drafts: { row: (typeof page)[number]; changes: Draft[] }[] = [];
  const wanted = new Map<RefTarget, Set<string>>();
  const want = (value: Formatted) => {
    if (value.kind !== "pending-refs") return;
    const set = wanted.get(value.target) ?? new Set<string>();
    for (const id of value.ids) set.add(id);
    wanted.set(value.target, set);
  };

  for (const row of page) {
    const changes: Draft[] = [];
    for (const [rawKey, before, after] of changePairs(row.action, row.changes)) {
      let draft: Draft;
      if (rawKey.startsWith("custom.")) {
        const key = rawKey.slice("custom.".length);
        const definition = definitionByKey.get(key);
        if (!definition) {
          draft = {
            field: rawKey,
            label: HISTORY_TEXT[locale].removedField(key),
            fieldState: "removed",
            before: isEmpty(before) ? EMPTY : HIDDEN,
            after: isEmpty(after) ? EMPTY : HIDDEN,
          };
        } else {
          const format = customFormat(definition, org.defaultCurrency);
          draft = {
            field: rawKey,
            label: definition.label,
            fieldState: definition.isArchived ? "archived" : "active",
            before: formatValue(before, format, locale, currency),
            after: formatValue(after, format, locale, currency),
          };
        }
      } else {
        const key = camelKey(rawKey);
        const core = coreFields[key];
        if (!core) continue;
        // An amount is shown in the currency of its time when the same entry changed both.
        const currencies = currencyPair(row.changes.currency, currency);
        draft = {
          field: key,
          label: core.label[locale],
          fieldState: "active",
          before: formatValue(before, core.format, locale, currencies[0]),
          after: formatValue(after, core.format, locale, currencies[1]),
        };
      }
      if (draft.before.kind === "empty" && draft.after.kind === "empty") continue;
      want(draft.before);
      want(draft.after);
      changes.push(draft);
    }
    drafts.push({ row, changes });
  }

  const labels = await resolveRefs(ctx.db, wanted);
  const finish = (value: Formatted): HistoryValue => {
    if (value.kind !== "pending-refs") return value;
    if (!value.multiple) {
      const id = value.ids[0]!;
      return {
        kind: "ref",
        entityType: value.target,
        id,
        label: labels.get(`${value.target}:${id}`) ?? null,
      };
    }
    return listValue(value.ids.map((id) => labels.get(`${value.target}:${id}`) || UNAVAILABLE[locale]));
  };

  const entries: HistoryEntry[] = drafts.map(({ row, changes }) => ({
    id: row.id,
    action: row.action,
    createdAt: iso(row.createdAt)!,
    actor: {
      kind: row.actorKind,
      id: row.actorId,
      label: row.actorName ?? row.apiKeyName ?? row.actorLabel,
    },
    changes: changes.map((change) => ({
      ...change,
      before: finish(change.before),
      after: finish(change.after),
    })),
  }));
  const last = page.at(-1);
  return {
    entries,
    nextCursor: rows.length > limit && last ? encodeCursor({ t: last.createdAtText, i: last.id }) : null,
  };
}
