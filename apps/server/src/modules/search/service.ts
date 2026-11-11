import { and, sql, type SQL } from "drizzle-orm";
import { SEARCH_TYPES, type SearchResult, type SearchType } from "@crm/shared/api/search";
import type { ApiScope } from "@crm/shared/roles";
import { contacts, deals, events, meetings, organizations, segments } from "../../db/schema";
import type { ServiceContext } from "../../core/context";
import { searchCondition } from "../../core/search-text";
import { visibleWhere } from "../../access/records";
import { validationError } from "../../http/errors";
import { hasScope, TYPE_SCOPES } from "../../records/scopes";
import { isValidTimeZone, param } from "../../records/sql";
import { getSetting } from "../../core/settings";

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
  /** Names compared for the exact and prefix tiers (contacts: both name orders). */
  names: SQL[];
  /** Matched exactly for the email tier. */
  emails: SQL[];
  /** Extra exact-email condition (contacts: additional emails). */
  extraEmail?: (lower: SQL) => SQL;
  /** Where the words must appear. */
  match: (q: string) => SQL | undefined;
};

const contactName = sql`concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})`;

function sources(timeZone: string): Source[] {
  return [
    {
      type: "contact",
      table: sql`${contacts}`,
      scope: TYPE_SCOPES.contact.read,
      title: sql`coalesce(nullif(trim(${contactName}), ''), ${contacts.email}, '')`,
      subtitle: sql`${contacts.email}`,
      names: [contactName, sql`concat_ws(' ', ${contacts.lastName}, ${contacts.firstName})`],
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
      names: [sql`${organizations.name}`, sql`${organizations.legalName}`],
      emails: [sql`${organizations.email}`],
      match: (q) => searchCondition(organizations.searchText, q),
    },
    {
      type: "deal",
      table: sql`${deals}`,
      scope: TYPE_SCOPES.deal.read,
      title: sql`${deals.title}`,
      subtitle: sql`case when ${deals.amount} is not null then ${deals.amount}::text || ' ' || ${deals.currency} end`,
      names: [sql`${deals.title}`],
      emails: [],
      match: (q) => searchCondition(deals.searchText, q),
    },
    {
      type: "event",
      table: sql`${events}`,
      scope: TYPE_SCOPES.event.read,
      title: sql`${events.title}`,
      subtitle: sql`to_char(${events.startAt} at time zone ${events.timeZone}, 'YYYY-MM-DD')`,
      names: [sql`${events.title}`],
      emails: [],
      match: (q) => searchCondition(events.searchText, q),
    },
    {
      type: "meeting",
      table: sql`${meetings}`,
      scope: TYPE_SCOPES.meeting.read,
      title: sql`${meetings.title}`,
      subtitle: sql`to_char(${meetings.startAt} at time zone ${param.text(timeZone)}, 'YYYY-MM-DD')`,
      names: [sql`${meetings.title}`],
      emails: [],
      match: (q) => searchCondition(meetings.searchText, q),
    },
    {
      type: "segment",
      table: sql`${segments}`,
      scope: TYPE_SCOPES.segment.read,
      title: sql`${segments.name}`,
      subtitle: sql`${segments.description}`,
      names: [sql`${segments.name}`],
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

function scoreSql(source: Source, q: string): SQL {
  const folded = sql`crm_fold(${param.text(q)})`;
  const prefix = sql`crm_fold(${param.text(escapeLike(q))}) || '%'`;
  const words = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const exact = sql.join(
    source.names.map((name) => sql`crm_fold(${name}) = ${folded}`),
    sql` or `,
  );
  const startsWith = sql.join(
    source.names.map((name) => sql`crm_fold(${name}) like ${prefix}`),
    sql` or `,
  );
  const allWords = sql.join(
    source.names.map((name) =>
      sql.join(
        words.map(
          (word) => sql`crm_fold(${name}) like '%' || crm_fold(${param.text(escapeLike(word))}) || '%'`,
        ),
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
    source.names.map((name) => sql`coalesce(similarity(crm_fold(${name}), ${folded}), 0)`),
    sql`, `,
  )})`;
  return sql`(greatest(
    case when coalesce(${exact}, false) then 100 else 0 end,
    ${email},
    case when coalesce(${startsWith}, false) then 80 else 0 end,
    case when coalesce(${allWords}, false) then 65 else 0 end,
    40
  ) + floor(9 * ${similarity}))::int`;
}

type Row = { id: string; title: string | null; subtitle: string | null; score: number };

async function searchSource(ctx: ServiceContext, source: Source, q: string, limit: number) {
  const match = source.match(q);
  if (!match) return [];
  const result = await ctx.db.execute<Row>(sql`
    select id, title, subtitle, score from (
      select ${source.table}.id as id, ${source.title} as title, ${source.subtitle} as subtitle,
        ${scoreSql(source, q)} as score
      from ${source.table}
      where ${and(visibleWhere(ctx, source.type, "read"), match)}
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
  const zone = await getSetting(ctx.db, "defaultTimeZone");
  const chosen = sources(isValidTimeZone(zone) ? zone : "UTC").filter(
    (source) => requested.includes(source.type) && hasScope(ctx, source.scope),
  );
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
