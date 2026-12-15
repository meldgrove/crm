import { and, inArray, sql } from "drizzle-orm";
import type { DuplicateCandidate } from "@crm/shared/api/contacts";
import { contacts } from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { visibleWhere } from "../../access/records";
import { contactName } from "./service";

/** Trigram similarity of folded names (words sorted) at which two contacts look alike. */
export const SIMILAR_NAME_THRESHOLD = 0.6;
const MAX_PAIRS = 200;

// For pg_trgm's intersection / union score, two sets with N trigrams in
// total may differ by at most N * (1 - threshold) / (1 + threshold).
// Hash collisions only reduce the number of differing bits, so this cheap
// check never excludes a match. PostgreSQL still scores every candidate.
const MAX_DIFFERENCE = (1 - SIMILAR_NAME_THRESHOLD) / (1 + SIMILAR_NAME_THRESHOLD);

type PairRow = { a_id: string; b_id: string; reason: "same_email" | "similar_name"; score: number };

/**
 * `GET /contacts/duplicates`: pairs of contacts the principal can read that
 * share an email address (primary or additional), or whose folded names are
 * similar in either word order. Names are compared within blocks of the same
 * first two letters of their sorted words, which keeps the comparison fast.
 * The older contact comes first.
 */
export async function findDuplicates(ctx: ServiceContext): Promise<{ items: DuplicateCandidate[] }> {
  requireScope(ctx, "contacts:read");
  const result = await ctx.db.execute<PairRow>(sql`
    with visible as (
      select ${contacts.id} as id, ${contacts.email} as email, ${contacts.additionalEmails} as additional,
        crm_fold(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})) as folded
      from ${contacts}
      where ${visibleWhere(ctx, "contact", "read")}
    ),
    addresses as (
      select id, address from visible, unnest(array_append(additional, email)) as address where address is not null
    ),
    same_email as (
      select distinct a.id as a_id, b.id as b_id
      from addresses a join addresses b on a.address = b.address and a.id < b.id
    ),
    names as (
      select id, array_to_string(array(
        select word from unnest(regexp_split_to_array(folded, '\\s+')) as word where word <> '' order by word
      ), ' ') as name_key
      from visible where folded is not null and trim(folded) <> ''
    ),
    keyed as (
      select id, name_key, left(name_key, 2) as prefix, signature.*
      from names cross join lateral (
        select count(*)::int as n, bit_or(set_bit(0::bit(128), hashtext(gram) & 127, 1)) as mask
        from unnest(show_trgm(name_key)) as gram
      ) signature
    ),
    similar_name as (
      select a.id as a_id, b.id as b_id, similarity(a.name_key, b.name_key) as score
      from keyed a join keyed b on a.prefix = b.prefix and a.id < b.id
      where case when bit_count(a.mask # b.mask) <= (a.n + b.n) * ${MAX_DIFFERENCE}::float8
        then similarity(a.name_key, b.name_key) >= ${SIMILAR_NAME_THRESHOLD}::real else false end
    )
    select a_id, b_id, 'same_email' as reason, 1.0::real as score from same_email
    union all
    select s.a_id, s.b_id, 'similar_name', s.score from similar_name s
    where not exists (select 1 from same_email e where e.a_id = s.a_id and e.b_id = s.b_id)
    order by reason, score desc, a_id, b_id
    limit ${MAX_PAIRS}`);
  const ids = [...new Set(result.rows.flatMap((row) => [row.a_id, row.b_id]))];
  if (ids.length === 0) return { items: [] };
  const rows = await ctx.db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      createdAt: contacts.createdAt,
    })
    .from(contacts)
    .where(and(inArray(contacts.id, ids), visibleWhere(ctx, "contact", "read")));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const summary = (row: (typeof rows)[number]) => ({ id: row.id, name: contactName(row), email: row.email });
  return {
    items: result.rows.flatMap((pair) => {
      const a = byId.get(pair.a_id);
      const b = byId.get(pair.b_id);
      if (!a || !b) return [];
      const [older, newer] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
      return { contact: summary(older), duplicate: summary(newer), reason: pair.reason };
    }),
  };
}
