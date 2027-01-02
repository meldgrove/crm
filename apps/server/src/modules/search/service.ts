import { and, sql, type Name, type SQL } from "drizzle-orm";
import { SEARCH_TYPES, type SearchResult, type SearchType } from "@crm/shared/api/search";
import type { ApiScope } from "@crm/shared/roles";
import { contacts, deals, organizations, segments } from "../../db/schema";
import { foldedName, indexedName } from "../../db/schema/contacts";
import type { ServiceContext } from "../../core/context";
import { searchCondition } from "../../core/search-text";
import { fewVisible, visibleWhere } from "../../access/records";
import { validationError } from "../../http/errors";
import { hasScope, TYPE_SCOPES } from "../../records/scopes";
import { param } from "../../records/sql";

/**
 * Global search across the record types the principal can read. Matching is
 * accent- and case-insensitive (crm_fold); every word must appear. Ranking
 * tiers: exact name or title (100), exact email (95), name prefix (80), all
 * words in the name (65), other fields (40); trigram similarity of the name
 * (0–8) breaks ties within a tier.
 */

type Source = {
  type: SearchType;
  table: SQL;
  scope: ApiScope;
  title: SQL;
  subtitle: SQL;
  /** Folded names compared for the exact and prefix tiers (contacts: both name orders). */
  names: SQL[];
  /** The names are indexed by how they start. */
  namesIndexed?: boolean;
  /** Matched exactly for the email tier. */
  emails: SQL[];
  /** Extra exact-email condition (contacts: additional emails). */
  extraEmail?: (lower: SQL) => SQL;
  /** Where the words must appear. */
  match: (q: string) => SQL | undefined;
};

const contactName = sql`concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})`;

function sources(): Source[] {
  return [
    {
      type: "contact",
      table: sql`${contacts}`,
      scope: TYPE_SCOPES.contact.read,
      title: sql`coalesce(nullif(trim(${contactName}), ''), ${contacts.email}, '')`,
      subtitle: sql`${contacts.email}`,
      names: [
        foldedName(contacts.firstName, contacts.lastName),
        foldedName(contacts.lastName, contacts.firstName),
      ],
      namesIndexed: true,
      emails: [sql`${contacts.email}`],
      extraEmail: (lower) => sql`${lower} = any(${contacts.additionalEmails})`,
      match: (q) => searchCondition(contacts.searchText, q),
    },
    {
      type: "organization",
      table: sql`${organizations}`,
      scope: TYPE_SCOPES.organization.read,
      title: sql`${organizations.name}`,
      subtitle: sql`coalesce(${organizations.addressCity}, ${organizations.email}, ${organizations.type})`,
      names: [sql`crm_fold(${organizations.name})`, sql`crm_fold(${organizations.legalName})`],
      emails: [sql`${organizations.email}`],
      match: (q) => searchCondition(organizations.searchText, q),
    },
    {
      type: "deal",
      table: sql`${deals}`,
      scope: TYPE_SCOPES.deal.read,
      title: sql`${deals.title}`,
      subtitle: sql`case when ${deals.amount} is not null then ${deals.amount}::text || ' ' || ${deals.currency} end`,
      names: [sql`crm_fold(${deals.title})`],
      emails: [],
      match: (q) => searchCondition(deals.searchText, q),
    },
    {
      type: "segment",
      table: sql`${segments}`,
      scope: TYPE_SCOPES.segment.read,
      title: sql`${segments.name}`,
      subtitle: sql`${segments.description}`,
      names: [sql`crm_fold(${segments.name})`],
      emails: [],
      match: (q) =>
        searchCondition(
          sql`coalesce(crm_fold(concat_ws(' ', ${segments.name}, ${segments.description})), '')`,
          q,
        ),
    },
  ];
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (match) => `\\${match}`);

const nameColumn = (_name: SQL, index: number) => sql.identifier(`folded_name${index}`);

/** SQL: one of the names starts with the query. */
const startsWith = (names: (SQL | Name)[], q: string) =>
  sql.join(
    names.map((name) => sql`${name} like crm_fold(${param.text(escapeLike(q))}) || '%'`),
    sql` or `,
  );

function scoreSql(source: Source, q: string): SQL {
  const names = source.names.map(nameColumn);
  const folded = sql`crm_fold(${param.text(q)})`;
  const words = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const exact = sql.join(
    names.map((name) => sql`${name} = ${folded}`),
    sql` or `,
  );
  const allWords = sql.join(
    names.map((name) =>
      sql.join(
        words.map((word) => sql`${name} like '%' || crm_fold(${param.text(escapeLike(word))}) || '%'`),
        sql` and `,
      ),
    ),
    sql` or `,
  );
  const lower = sql`lower(${param.text(q)})`;
  const emailConditions = [
    ...source.emails.map((email) => sql`lower(${email}) = ${lower}`),
    ...(source.extraEmail ? [source.extraEmail(lower)] : []),
  ];
  const email =
    emailConditions.length > 0
      ? sql`case when ${sql.join(emailConditions, sql` or `)} then 95 else 0 end`
      : sql`0`;
  const similarity = sql`greatest(${sql.join(
    names.map((name) => sql`coalesce(similarity(${name}, ${folded}), 0)`),
    sql`, `,
  )})`;
  return sql`(greatest(
    case when coalesce(${exact}, false) then 100 else 0 end,
    ${email},
    case when coalesce(${startsWith(names, q)}, false) then 80 else 0 end,
    case when coalesce(${allWords}, false) then 65 else 0 end,
    40
  ) + floor(9 * ${similarity}))::int`;
}

type Row = { id: string; title: string | null; subtitle: string | null; score: number };

async function rankSource(ctx: ServiceContext, source: Source, q: string, limit: number, where?: SQL) {
  const names = source.names.map((name, index) => sql`${name} as ${nameColumn(name, index)}`);
  // `offset 0` keeps PostgreSQL from folding a name again wherever the score
  // uses it: folding is the expensive part.
  const result = await ctx.db.execute<Row>(sql`
    select id, title, subtitle, score from (
      select ${source.table}.id as id, ${source.title} as title, ${source.subtitle} as subtitle,
        ${scoreSql(source, q)} as score
      from (
        select *, ${sql.join(names, sql`, `)} from ${source.table} where ${where} offset 0
      ) ${source.table}
    ) ranked
    order by score desc, lower(title) asc, id asc
    limit ${limit}`);
  return result.rows.map((row) => ({
    type: source.type,
    id: row.id,
    title: row.title ?? "",
    subtitle: row.subtitle || null,
    score: Number(row.score),
  }));
}

async function searchSource(ctx: ServiceContext, source: Source, q: string, limit: number) {
  const match = source.match(q);
  if (!match) return [];
  const few = source.type === "contact" ? await fewVisible(ctx, source.type) : undefined;
  const where = and(visibleWhere(ctx, source.type, "read"), few && sql`${contacts.id} = any(${few})`, match);
  // One or two letters match a large part of all contacts. When enough names
  // start with them, nothing else can make it into the result: every lower
  // tier ends below 80. Only an exact email address ranks higher, and it
  // contains an @. Other signs take the long way too: folding can turn them
  // into signs that mean something in a pattern.
  if (source.namesIndexed && !few && /^[\p{L}\p{N} ]+$/u.test(q)) {
    const best = await rankSource(
      ctx,
      source,
      q,
      limit,
      and(where, sql`(${startsWith(source.names.map(indexedName), q)})`),
    );
    if (best.length === limit) return best;
  }
  return rankSource(ctx, source, q, limit, where);
}

/** `GET /search`: up to `limit` results per type, best first. */
export async function globalSearch(
  ctx: ServiceContext,
  query: { q: string; types?: string; limit: number },
): Promise<{ results: SearchResult[] }> {
  const requested = query.types
    ? query.types
        .split(",")
        .map((type) => type.trim())
        .filter(Boolean)
    : [...SEARCH_TYPES];
  const unknown = requested.filter((type) => !(SEARCH_TYPES as readonly string[]).includes(type));
  if (unknown.length > 0) throw validationError({ types: [`Unknown types: ${unknown.join(", ")}`] });
  const chosen = sources().filter((source) => requested.includes(source.type) && hasScope(ctx, source.scope));
  const groups = await Promise.all(chosen.map((source) => searchSource(ctx, source, query.q, query.limit)));
  const order = new Map(SEARCH_TYPES.map((type, index) => [type, index]));
  const results = groups
    .flat()
    .sort(
      (a, b) =>
        b.score - a.score ||
        order.get(a.type)! - order.get(b.type)! ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id),
    );
  return { results: results.map(({ type, id, title, subtitle }) => ({ type, id, title, subtitle })) };
}
