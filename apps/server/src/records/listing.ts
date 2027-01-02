import { roleAtLeast } from "@crm/shared/roles";
import { and, isNotNull, sql, type SQL } from "drizzle-orm";
import type { RecordList, RecordListQuery, RecordRow } from "@crm/shared/api/records";
import type { FilterState } from "@crm/shared/filters";
import type { AccessLevel } from "@crm/shared/roles";
import type { RecordType } from "@crm/shared/entities";
import { requireScope, type ServiceContext } from "../core/context";
import { accessWhere } from "../access/rule";
import { fewVisible, visibleCount, visibleWhere } from "../access/records";
import { searchCondition } from "../core/search-text";
import { forbidden, validationError } from "../http/errors";
import type { DbOrTx } from "../db/client";
import type { Principal } from "../auth/principal";
import type { RecordTypeDefinition, SqlEnv } from "./definition";
import { loadFieldSet, type FieldSet, type ResolvedField } from "./fields";
import { compileFilter, parseFilter } from "./filters";
import { loadSqlEnv, param, sortSql, valueSql } from "./sql";
import { recordType } from "./registry";

/**
 * The listing engine behind every record list, CSV export and saved view:
 * access, search, filters, sort, pagination and column projection in one
 * query, plus a count.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a list shows; the parsed form of RecordListQuery and ExportRequest. */
export type ListInput = {
  q?: string;
  filter?: string | FilterState;
  sort?: string;
  direction?: "asc" | "desc";
  /** Field keys in order (default: the default columns). Unknown keys are ignored. */
  columns?: string[];
  ids?: string[];
  /** Administrators only: deleted records instead of active ones. */
  deleted?: boolean;
};

export type PreparedList = {
  definition: RecordTypeDefinition;
  set: FieldSet;
  env: SqlEnv;
  where: SQL;
  /** Set when the list shows everything the principal can read: a faster way to count it. */
  total?: SQL<number>;
  /** The principal can read only a few records: `where` picks them by id. */
  few: boolean;
  order: SQL;
  columns: ResolvedField[];
};

const splitList = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** RecordListQuery (query string) → ListInput. */
export function listInputFromQuery(query: Partial<RecordListQuery>): ListInput {
  return {
    q: query.q,
    filter: query.filter,
    sort: query.sort,
    direction: query.direction,
    columns: query.columns === undefined ? undefined : splitList(query.columns),
    ids: query.ids === undefined ? undefined : splitList(query.ids),
    deleted: query.deleted === "true",
  };
}

/** SQL: the access level the principal holds on each row ('read' | 'write' | 'manage'). */
export function accessLevelSql(principal: Principal, definition: RecordTypeDefinition): SQL {
  if (principal.kind === "system" || roleAtLeast(principal.role, "admin")) return sql`'manage'`;
  const { table } = definition;
  const columns = { id: table.id, ownerId: table.ownerId, teamId: table.teamId };
  return sql`(case when ${accessWhere(principal, definition.type, columns, "manage")} then 'manage' when ${accessWhere(principal, definition.type, columns, "write")} then 'write' else 'read' end)`;
}

/** The columns to project: the primary field first, then the requested (or default) fields. */
function resolveColumns(set: FieldSet, keys: string[] | undefined): ResolvedField[] {
  const requested =
    keys === undefined
      ? set.fields.filter((field) => field.defaultVisible && !field.archived)
      : keys
          .map((key) => set.byKey.get(key.split(":")[0]!.trim()))
          .filter((field): field is ResolvedField => field !== undefined);
  const columns = [set.primary, ...requested.filter((field) => field !== set.primary)];
  return columns.filter((field, index) => columns.indexOf(field) === index).slice(0, 200);
}

function orderSql(set: FieldSet, env: SqlEnv, input: ListInput): SQL {
  const { definition } = set;
  const key = input.sort ?? definition.defaultSort.field;
  const field = set.byKey.get(key);
  if (!field) throw validationError({ sort: [`Unknown sort field: ${key}`] }, `Unknown sort field: ${key}`);
  const expressions = sortSql(definition, field, env);
  if (expressions.length === 0) {
    throw validationError({ sort: [`${field.label} can't be sorted`] }, `${field.label} can't be sorted`);
  }
  const direction =
    (input.direction ?? (input.sort ? "asc" : definition.defaultSort.direction)) === "desc"
      ? sql.raw("desc")
      : sql.raw("asc");
  const nulls = field.core && "neverNull" in field.core && field.core.neverNull ? sql`` : sql` nulls last`;
  const parts = expressions.map((expression) => sql`${expression} ${direction}${nulls}`);
  parts.push(sql`${definition.table.id} asc`);
  return sql.join(parts, sql`, `);
}

/**
 * The base condition: the principal can read the record and it is active —
 * or, for `deleted`, deleted (administrators only).
 */
function baseWhere(ctx: ServiceContext, definition: RecordTypeDefinition, deleted: boolean): SQL {
  if (!deleted) return visibleWhere(ctx, definition.type, "read")!;
  if (!roleAtLeast(ctx.principal.role, "admin"))
    throw forbidden("Only administrators can list deleted records");
  const { table } = definition;
  return and(
    isNotNull(table.deletedAt),
    accessWhere(ctx.principal, definition.type, { id: table.id }, "read"),
  )!;
}

/** Resolves a list input for the principal: checks scope, fields, filter and sort. */
export async function prepareList(
  ctx: ServiceContext,
  type: RecordType | RecordTypeDefinition,
  input: ListInput,
): Promise<PreparedList> {
  const definition = typeof type === "string" ? recordType(type) : type;
  requireScope(ctx, definition.scopes.read);
  const env = await loadSqlEnv(ctx.db, ctx.principal);
  const set = await loadFieldSet(ctx.db, definition, env.currency);
  const conditions: (SQL | undefined)[] = [baseWhere(ctx, definition, input.deleted ?? false)];
  if (input.q) conditions.push(searchCondition(definition.table.searchText, input.q));
  const filter = typeof input.filter === "string" ? parseFilter(input.filter) : input.filter;
  if (filter) conditions.push(compileFilter(set, filter, env));
  if (input.ids !== undefined) {
    const invalid = input.ids.find((id) => !UUID.test(id));
    if (invalid) throw validationError({ ids: [`Not a valid id: ${invalid}`] }, `Not a valid id: ${invalid}`);
    conditions.push(sql`${definition.table.id} = any(${param.uuidArray(input.ids)})`);
  }
  const few = input.deleted ? undefined : await fewVisible(ctx, definition.type);
  const everything = !few && !input.deleted && conditions.filter(Boolean).length === 1;
  return {
    definition,
    set,
    env,
    where: and(...conditions, few && sql`${definition.table.id} = any(${few})`)!,
    few: few !== undefined,
    total: everything ? visibleCount(ctx, definition.type) : undefined,
    order: orderSql(set, env, input),
    columns: resolveColumns(set, input.columns),
  };
}

/** The same list with one more condition. */
export function narrowList(list: PreparedList, condition: SQL): PreparedList {
  return { ...list, where: and(list.where, condition)!, total: undefined };
}

type RawRow = { id: string; version: number; access: AccessLevel } & Record<string, unknown>;

/** One page of rows of a prepared list. */
export async function selectRows(
  ctx: ServiceContext,
  list: PreparedList,
  limit: number,
  offset: number,
): Promise<RecordRow[]> {
  const { definition, env, columns } = list;
  const projections = columns.map(
    (field, index) => sql`to_jsonb(${valueSql(definition, field, env)}) as ${sql.identifier(`c${index}`)}`,
  );
  const result = await ctx.db.execute<RawRow>(sql`
    select ${definition.table.id} as id, ${definition.table.version} as version,
      ${accessLevelSql(ctx.principal, definition)} as access, ${sql.join(projections, sql`, `)}
    from ${definition.table}
    where ${list.where}
    order by ${list.order}
    limit ${limit} offset ${offset}`);
  return result.rows.map((row) => ({
    id: row.id,
    version: Number(row.version),
    access: row.access,
    values: Object.fromEntries(columns.map((field, index) => [field.key, row[`c${index}`] ?? null])),
  }));
}

export async function countRows(db: DbOrTx, list: PreparedList): Promise<number> {
  const result = await db.execute<{ total: number }>(
    list.total
      ? sql`select ${list.total} as total`
      : sql`select count(*)::int as total from ${list.definition.table} where ${list.where}`,
  );
  return Number(result.rows[0]?.total ?? 0);
}

/** `GET /<records>`: one page of a record list with the total. */
export async function listRecords(
  ctx: ServiceContext,
  type: RecordType,
  query: Partial<RecordListQuery>,
): Promise<RecordList> {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 50;
  const list = await prepareList(ctx, type, listInputFromQuery(query));
  const [items, total] = await Promise.all([
    selectRows(ctx, list, pageSize, (page - 1) * pageSize),
    countRows(ctx.db, list),
  ]);
  return { items, total, page, pageSize };
}

/**
 * The SQL condition of a filter state on a record type's table, for the
 * principal of `ctx` (relation filters only see related records it can
 * read). Used by dynamic segments: `select … from contacts where
 * deleted_at is null and <condition>`. Undefined when the state has no
 * rules; throws a readable 422 for invalid rules. The condition references
 * the type's table by name, so do not alias it.
 */
export async function filterCondition(
  ctx: { db: DbOrTx; principal: Principal },
  type: RecordType,
  state: FilterState,
): Promise<SQL | undefined> {
  const compile = await loadFilterCompiler(ctx, type);
  return compile(state);
}

/** Reuse the same settings and field catalog when checking several saved filters. */
export async function loadFilterCompiler(ctx: { db: DbOrTx; principal: Principal }, type: RecordType) {
  const definition = recordType(type);
  const env = await loadSqlEnv(ctx.db, ctx.principal);
  const set = await loadFieldSet(ctx.db, definition, env.currency);
  return (state: FilterState) => compileFilter(set, state, env);
}
