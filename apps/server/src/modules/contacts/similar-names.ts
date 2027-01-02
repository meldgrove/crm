import { setImmediate as nextTurn } from "node:timers/promises";

/** A name to compare, with a number for each of its trigrams. Names are compared within a `block` only. */
export type NameEntry = { id: string; block: string; trigrams: number[] };
export type NamePair = { a: string; b: string; score: number };

/** How long the comparison may hold up other requests at a time. */
const SLICE_MS = 10;

const byRank = (x: NamePair, y: NamePair) =>
  y.score - x.score || (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0);

export const pairKey = (a: string, b: string) => `${a}:${b}`;

/**
 * The `limit` most similar pairs of names: highest score first, then by id,
 * the smaller id as `a`. Exactly pg_trgm's `similarity()` (shared trigrams /
 * all trigrams, in single precision) for the trigrams of `show_trgm()`, but
 * instead of comparing each name with every other one, an index from trigram
 * to names counts the shared ones. Ids are lowercase UUIDs, which sort as
 * text like they do in PostgreSQL.
 */
export async function similarNames(
  entries: NameEntry[],
  options: { threshold: number; limit: number; exclude: ReadonlySet<string> },
): Promise<NamePair[]> {
  const { limit, exclude } = options;
  const blocks = new Map<string, NameEntry[]>();
  for (const entry of entries) {
    if (entry.trigrams.length === 0) continue;
    const block = blocks.get(entry.block);
    if (block) block.push(entry);
    else blocks.set(entry.block, [entry]);
  }

  let best: NamePair[] = [];
  // Rises to the score of the last pair that still makes it into the result.
  let threshold = Math.fround(options.threshold);
  const keepBest = () => {
    best.sort(byRank);
    best = best.slice(0, limit);
    if (best.length === limit) threshold = Math.max(threshold, best[limit - 1]!.score);
  };

  const shared = new Int32Array(entries.length);
  const sizes = new Int32Array(entries.length);

  /** Compares a name with the ones before it. No `await` in here: that would keep V8 from optimizing it. */
  const compareWithEarlier = (block: NameEntry[], i: number, holders: Map<number, number[]>) => {
    const entry = block[i]!;
    const size = entry.trigrams.length;
    sizes[i] = size;
    shared.fill(0, 0, i);
    for (const trigram of entry.trigrams) {
      const earlier = holders.get(trigram);
      if (!earlier) {
        holders.set(trigram, [i]);
        continue;
      }
      for (let k = 0; k < earlier.length; k++) shared[earlier[k]!]!++;
      earlier.push(i);
    }
    // Together two names have at least as many trigrams as this one alone, so
    // a pair that shares fewer than that stays below the threshold. This
    // settles nearly all pairs; the margin is for rounding.
    const enough = Math.ceil(threshold * size - 0.001);
    for (let j = 0; j < i; j++) {
      const count = shared[j]!;
      if (count < enough) continue;
      const score = Math.fround(count / (size + sizes[j]! - count));
      if (score < threshold) continue;
      const other = block[j]!;
      const [a, b] = entry.id < other.id ? [entry.id, other.id] : [other.id, entry.id];
      if (exclude.has(pairKey(a, b))) continue;
      best.push({ a, b, score });
      if (best.length >= limit * 10) keepBest();
    }
  };

  let sliceStarted = performance.now();
  for (const block of blocks.values()) {
    const holders = new Map<number, number[]>();
    for (let i = 0; i < block.length; i++) {
      if (performance.now() - sliceStarted > SLICE_MS) {
        await nextTurn();
        sliceStarted = performance.now();
      }
      compareWithEarlier(block, i, holders);
    }
  }
  keepBest();
  return best;
}
