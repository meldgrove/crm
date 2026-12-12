import { sql, type SQL } from "drizzle-orm";
import type {
  SimilarOrganization,
  SimilarOrganizationsQuery,
  SimilarReason,
} from "@crm/shared/api/organizations";
import { requireScope, type ServiceContext } from "../../core/context";
import { visibleWhere } from "../../access/records";
import { organizations } from "../../db/schema";
import { param } from "../../records/sql";
import { READ_SCOPE } from "./service";

/**
 * Possible duplicates of an organization someone is about to create (or is
 * editing): organizations the principal can read whose folded names are
 * alike, or whose website or email domain is the domain of the given
 * website or email address. Legal forms (e.V., GmbH, Inc, …) and
 * punctuation don't count when comparing names, and addresses at common
 * free email providers don't count as a shared domain.
 */

/** Trigram similarity of name keys at which two names look alike. */
export const SIMILAR_NAME_THRESHOLD = 0.45;
/** Similarity of one name to the best matching words of the other (e.g. "Acme" in "Acme Foundation"). */
export const CONTAINED_NAME_THRESHOLD = 0.8;
const MAX_RESULTS = 10;

/** Folded words that are dropped from name keys (legal forms and articles). */
const IGNORED_WORDS = String.raw`\m(e v|ev|ggmbh|gmbh|ag|ug|gbr|eg|kg|co|inc|corp|ltd|llc|the)\M`;

/** Domains shared by many unrelated people; an address there says nothing about its organization. */
export const PERSONAL_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "mail.com",
  "gmx.de",
  "gmx.net",
  "gmx.at",
  "gmx.ch",
  "web.de",
  "t-online.de",
  "freenet.de",
  "posteo.de",
  "mailbox.org",
]);

/** SQL: the comparison key of a name (folded, without punctuation and legal forms). */
function nameKey(value: SQL): SQL {
  return sql`btrim(regexp_replace(regexp_replace(regexp_replace(crm_fold(${value}), '[[:punct:][:space:]]+', ' ', 'g'), ${param.text(IGNORED_WORDS)}, ' ', 'g'), ' +', ' ', 'g'))`;
}

/** SQL: the host of a stored website, lowercase and without `www.` (null when there is none). */
export function websiteDomain(value: SQL): SQL {
  const host = sql`split_part(split_part(split_part(split_part(regexp_replace(lower(btrim(${value})), '^[a-z][a-z0-9+.-]*://', ''), '/', 1), '?', 1), '#', 1), ':', 1)`;
  return sql`nullif(regexp_replace(regexp_replace(${host}, '^www\\.', ''), '\\.$', ''), '')`;
}

/** SQL: the domain of a stored email address. */
function emailDomain(value: SQL): SQL {
  return sql`nullif(split_part(lower(btrim(${value})), '@', 2), '')`;
}

/** The host of a website (or the domain of an email address), like the SQL above; null without a dot. */
export function domainOf(value: string | null | undefined): string | null {
  let text = value?.trim().toLowerCase() ?? "";
  if (!text) return null;
  if (!text.includes("/") && text.includes("@")) text = text.slice(text.lastIndexOf("@") + 1);
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  text = text.split(/[/?#:]/)[0] ?? "";
  text = text.replace(/^www\./, "").replace(/\.$/, "");
  return text.includes(".") ? text : null;
}

type Row = {
  id: string;
  name: string;
  type: string | null;
  website: string | null;
  address_city: string | null;
  similar_name: boolean;
  same_domain: boolean;
};

/** `GET /organizations/similar`. */
export async function findSimilarOrganizations(
  ctx: ServiceContext,
  query: SimilarOrganizationsQuery,
): Promise<{ items: SimilarOrganization[] }> {
  requireScope(ctx, READ_SCOPE);
  const name = query.name?.trim() ?? "";
  const domains = [
    ...new Set([domainOf(query.website), domainOf(query.email)].filter((domain) => domain !== null)),
  ].filter((domain) => !PERSONAL_EMAIL_DOMAINS.has(domain));
  if (name.length < 2 && domains.length === 0) return { items: [] };
  const result = await ctx.db.execute<Row>(sql`
    with input as (select ${nameKey(param.text(name))} as key),
    candidates as (
      select ${organizations.id} as id, ${organizations.name} as name, ${organizations.type} as type,
        ${organizations.website} as website, ${organizations.addressCity} as address_city,
        k.key, i.key as input_key,
        coalesce(${websiteDomain(sql`${organizations.website}`)} = any(${param.textArray(domains)}), false)
          or coalesce(${emailDomain(sql`${organizations.email}`)} = any(${param.textArray(domains)}), false)
          as same_domain
      from ${organizations}
      cross join input i
      cross join lateral (select ${nameKey(sql`${organizations.name}`)} as key) k
      where ${visibleWhere(ctx, "organization", "read")}
        ${query.excludeId ? sql`and ${organizations.id} <> ${param.uuid(query.excludeId)}` : sql``}
    ),
    scored as (
      select *,
        case when length(input_key) < 2 or length(key) < 2 then 0
          else greatest(
            case when key = input_key then 1 else similarity(key, input_key) end,
            case when least(length(key), length(input_key)) >= 4
              then greatest(strict_word_similarity(input_key, key), strict_word_similarity(key, input_key)) * 0.9
              else 0 end
          ) end as score,
        case when length(input_key) < 2 or length(key) < 2 then false
          else key = input_key
            or similarity(key, input_key) >= ${SIMILAR_NAME_THRESHOLD}::real
            or (least(length(key), length(input_key)) >= 4
              and greatest(strict_word_similarity(input_key, key), strict_word_similarity(key, input_key))
                >= ${CONTAINED_NAME_THRESHOLD}::real)
          end as similar_name
      from candidates
    )
    select id, name, type, website, address_city, similar_name, same_domain
    from scored
    where similar_name or same_domain
    order by (same_domain and similar_name) desc, score desc, same_domain desc, lower(name), id
    limit ${MAX_RESULTS}`);
  return {
    items: result.rows.map((row) => {
      const reasons: SimilarReason[] = [];
      if (row.similar_name) reasons.push("similar_name");
      if (row.same_domain) reasons.push("same_domain");
      return {
        id: row.id,
        name: row.name,
        type: row.type,
        website: row.website,
        addressCity: row.address_city,
        reasons,
      };
    }),
  };
}
