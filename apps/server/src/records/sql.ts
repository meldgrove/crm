import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { ShareableType } from "@crm/shared/entities";
import type { DbOrTx } from "../db/client";
import type { Principal } from "../auth/principal";
import { accessWhere } from "../access/rule";
import { seesContacts } from "../access/contacts";
import { getSettings } from "../core/settings";
import type { RecordTypeDefinition, RelationSpec, SqlEnv } from "./definition";
import { customKeyOf, type ResolvedField } from "./fields";

/** Typed parameters (node-postgres sends parameters untyped). */
export const param = {
  text: (value: string) => sql`${value}::text`,
  numeric: (value: number | string) => sql`${String(value)}::numeric`,
  int: (value: number) => sql`${value}::int`,
  date: (value: string) => sql`${value}::date`,
  timestamptz: (value: string) => sql`${value}::timestamptz`,
  uuid: (value: string) => sql`${value}::uuid`,
  textArray: (values: string[]) => sql`${sql.param(values)}::text[]`,
  uuidArray: (values: string[]) => sql`${sql.param(values)}::uuid[]`,
};

/** A timestamptz as an ISO 8601 UTC string, like `Date.prototype.toISOString`. */
export function isoTimestamp(expression: SQLWrapper): SQL {
  return sql`to_char(${expression} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

/** Whether `zone` is a time zone this runtime (and so PostgreSQL's tz database) knows. */
export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Settings the SQL of lists and filters depends on, for this principal. */
export async function loadSqlEnv(db: DbOrTx, principal: Principal): Promise<SqlEnv> {
  const settings = await getSettings(db);
  return {
    principal,
    timeZone: isValidTimeZone(settings.defaultTimeZone) ? settings.defaultTimeZone : "UTC",
    currency: settings.defaultCurrency,
  };
}

/**
 * SQL: the principal may read the record under `alias` of a shareable table.
 * Contacts also need `seesContacts` (API keys: `contacts:read`).
 */
export function readableBy(env: Pick<SqlEnv, "principal">, entityType: ShareableType, alias = "r"): SQL {
  if (entityType === "contact" && !seesContacts(env.principal)) return sql`false`;
  return accessWhere(
    env.principal,
    entityType,
    {
      id: sql.raw(`${alias}.id`),
      ownerId: sql.raw(`${alias}.owner_id`),
      teamId: sql.raw(`${alias}.team_id`),
    },
    "read",
  );
}

function customColumn(definition: RecordTypeDefinition): SQLWrapper {
  return definition.table.customFields ?? sql`'{}'::jsonb`;
}

/** The stored JSON value of a custom field. */
export function customJson(definition: RecordTypeDefinition, key: string): SQL {
  return sql`(${customColumn(definition)} -> ${param.text(key)})`;
}

/**
 * The typed SQL value of a scalar field: core fields read their column;
 * custom fields cast their JSON value, and a value of the wrong JSON type
 * reads as null instead of failing the query.
 */
export function scalarSql(definition: RecordTypeDefinition, field: ResolvedField): SQL {
  if (field.core) {
    if (!("sql" in field.core)) throw new Error(`Field ${field.key} has no scalar SQL`);
    return sql`${field.core.sql}`;
  }
  const key = customKeyOf(field.key)!;
  const json = customJson(definition, key);
  const text = sql`(${customColumn(definition)} ->> ${param.text(key)})`;
  switch (field.kind) {
    case "number":
    case "currency":
      return sql`(case when jsonb_typeof(${json}) = 'number' then (${text})::numeric end)`;
    case "date":
      return sql`(case when jsonb_typeof(${json}) = 'string' and pg_input_is_valid(${text}, 'date') then (${text})::date end)`;
    case "datetime":
      return sql`(case when jsonb_typeof(${json}) = 'string' and pg_input_is_valid(${text}, 'timestamptz') then (${text})::timestamptz end)`;
    case "boolean":
      return sql`(case when jsonb_typeof(${json}) = 'boolean' then (${json})::boolean end)`;
    default:
      return text;
  }
}

const PRINCIPAL_TABLES = { user: sql.raw("users"), team: sql.raw("teams") };

function principalRef(kind: "user" | "team", column: SQLWrapper): SQL {
  return sql`(select json_build_object('id', x.id, 'label', x.name) from ${PRINCIPAL_TABLES[kind]} x where x.id = ${column})`;
}

function principalLabel(kind: "user" | "team", column: SQLWrapper): SQL {
  return sql`(select lower(x.name) from ${PRINCIPAL_TABLES[kind]} x where x.id = ${column})`;
}

/** SQL: some related record (alias `r`) the principal can read matches `condition`. */
export function relationSome(spec: RelationSpec, env: SqlEnv, condition: SQL = sql`true`): SQL {
  return sql`exists (select 1 from ${spec.from} where ${spec.where} and r.deleted_at is null and ${readableBy(env, spec.entityType)} and ${condition})`;
}

function relationPick(spec: RelationSpec, env: SqlEnv, select: SQL): SQL {
  const order = spec.orderBy ? sql`order by ${spec.orderBy}` : sql`order by r.id`;
  return sql`(select ${select} from ${spec.from} where ${spec.where} and r.deleted_at is null and ${readableBy(env, spec.entityType)} ${order} limit 1)`;
}

/** The value a list row carries for a field (JSON-compatible). */
export function valueSql(definition: RecordTypeDefinition, field: ResolvedField, env: SqlEnv): SQL {
  if (field.source === "custom") return customJson(definition, customKeyOf(field.key)!);
  const core = field.core!;
  switch (core.kind) {
    case "user":
    case "team":
      return principalRef(core.kind, core.sql);
    case "actor":
      return sql`json_build_object('kind', ${core.actor.kind}, 'id', ${core.actor.id}, 'label', ${core.actor.label})`;
    case "relation":
      return relationPick(
        core.relation,
        env,
        sql`json_build_object('id', r.id, 'label', ${core.relation.label})`,
      );
    case "datetime":
      return isoTimestamp(core.sql);
    default:
      return sql`${core.sql}`;
  }
}

/** Sort expressions of a field (empty when it cannot be sorted). */
export function sortSql(definition: RecordTypeDefinition, field: ResolvedField, env: SqlEnv): SQL[] {
  if (!field.sortable) return [];
  const core = field.core;
  if (core && "sortSql" in core && core.sortSql) return core.sortSql;
  if (core?.kind === "user" || core?.kind === "team") return [principalLabel(core.kind, core.sql)];
  if (core?.kind === "actor") return [sql`lower(nullif(${core.actor.label}, ''))`];
  if (core?.kind === "relation") {
    return [relationPick(core.relation, env, sql`lower(${core.relation.label})`)];
  }
  const value = scalarSql(definition, field);
  switch (field.kind) {
    case "text":
    case "textarea":
    case "email":
    case "phone":
    case "url":
      return [sql`lower(nullif(${value}, ''))`];
    case "select": {
      const values = (field.options ?? []).map((option) => option.value);
      return values.length > 0 ? [sql`array_position(${param.textArray(values)}, ${value})`, value] : [value];
    }
    default:
      return [value];
  }
}
