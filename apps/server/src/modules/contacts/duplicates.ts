import { and, inArray, sql } from "drizzle-orm";
import type { DuplicateCandidate } from "@crm/shared/api/contacts";
import { contacts } from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { visibleWhere } from "../../access/records";
import { contactName } from "./service";
import { pairKey, similarNames, type NameEntry } from "./similar-names";

/** Trigram similarity of folded names (words sorted) at which two contacts look alike. */
export const SIMILAR_NAME_THRESHOLD = 0.6;
const MAX_PAIRS = 200;

type VisibleRow = {
  id: string;
  email: string | null;
  /** Null without any: most contacts have none, and parsing empty arrays adds up. */
  additional: string[] | null;
  block: string;
  trigrams: string;
};
type Pair = { a: string; b: string; reason: DuplicateCandidate["reason"] };

const byIds = (x: Pair, y: Pair) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0);

/** How many contacts to read at a time: the next batch waits for other requests. */
const BATCH = 2000;

/**
 * Pairs that share an address, by `pairKey`. Of one address at most the first
 * MAX_PAIRS pairs in id order: later ones can't make it into the result.
 */
function sharedAddresses(holders: Map<string, string[]>): Map<string, Pair> {
  const pairs = new Map<string, Pair>();
  for (const ids of holders.values()) {
    ids.sort();
    let left = MAX_PAIRS;
    for (let i = 0; i < ids.length && left > 0; i++) {
      for (let j = i + 1; j < ids.length && left > 0; j++, left--) {
        const [a, b] = [ids[i]!, ids[j]!];
        pairs.set(pairKey(a, b), { a, b, reason: "same_email" });
      }
    }
  }
  return pairs;
}

/**
 * `GET /contacts/duplicates`: pairs of contacts the principal can read that
 * share an email address (primary or additional), or whose folded names are
 * similar in either word order. Names are compared within blocks of the same
 * first two letters of their sorted words, which keeps the comparison fast.
 * The older contact comes first.
 */
export async function findDuplicates(ctx: ServiceContext): Promise<{ items: DuplicateCandidate[] }> {
  requireScope(ctx, "contacts:read");
  const names: NameEntry[] = [];
  // Who has which address, and a number per trigram: numbers take far less
  // memory than millions of short texts.
  const holders = new Map<string, string[]>();
  const numbers = new Map<string, number>();
  const addAddress = (id: string, address: string) => {
    const ids = holders.get(address);
    if (!ids) holders.set(address, [id]);
    // A contact can hold the same address twice.
    else if (ids.at(-1) !== id) ids.push(id);
  };
  const numberOf = (trigram: string) => {
    const known = numbers.get(trigram);
    if (known !== undefined) return known;
    numbers.set(trigram, numbers.size);
    return numbers.size - 1;
  };
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`declare visible_names no scroll cursor for
    select ${contacts.id} as id, ${contacts.email} as email,
      case when cardinality(${contacts.additionalEmails}) > 0 then ${contacts.additionalEmails} end as additional,
      left(name.key, 2) as block, array_to_string(show_trgm(name.key), ',') as trigrams
    from ${contacts} cross join lateral (
      select array_to_string(array(
        select word from unnest(regexp_split_to_array(
          crm_fold(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '\\s+')) as word
        where word <> '' order by word
      ), ' ') as key
      offset 0
    ) name
    where ${visibleWhere(ctx, "contact", "read")}`);
    for (;;) {
      const { rows } = await tx.execute<VisibleRow>(sql.raw(`fetch ${BATCH} from visible_names`));
      for (const { id, email, additional, block, trigrams } of rows) {
        if (email !== null) addAddress(id, email);
        for (const address of additional ?? []) addAddress(id, address);
        // pg_trgm keeps letters and digits only, so a trigram never contains a comma.
        names.push({ id, block, trigrams: trigrams ? trigrams.split(",").map(numberOf) : [] });
      }
      if (rows.length < BATCH) break;
    }
  });

  const sameEmail = sharedAddresses(holders);
  const pairs: Pair[] = [...sameEmail.values()].sort(byIds).slice(0, MAX_PAIRS);
  if (pairs.length < MAX_PAIRS) {
    const similar = await similarNames(names, {
      threshold: SIMILAR_NAME_THRESHOLD,
      limit: MAX_PAIRS - pairs.length,
      exclude: new Set(sameEmail.keys()),
    });
    pairs.push(...similar.map(({ a, b }) => ({ a, b, reason: "similar_name" as const })));
  }
  const ids = [...new Set(pairs.flatMap((pair) => [pair.a, pair.b]))];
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
    items: pairs.flatMap((pair) => {
      const a = byId.get(pair.a);
      const b = byId.get(pair.b);
      if (!a || !b) return [];
      const [older, newer] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
      return { contact: summary(older), duplicate: summary(newer), reason: pair.reason };
    }),
  };
}
