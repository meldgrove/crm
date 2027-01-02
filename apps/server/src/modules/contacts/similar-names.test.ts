import { describe, expect, it } from "vitest";
import { similarNames, type NameEntry } from "./similar-names";

const numbers = new Map<string, number>();

/** The trigrams of pg_trgm, as numbers, for a folded name of letters and single spaces. */
function trigrams(name: string): number[] {
  const all = new Set<number>();
  for (const word of name.split(" ").filter(Boolean)) {
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) {
      const trigram = padded.slice(i, i + 3);
      if (!numbers.has(trigram)) numbers.set(trigram, numbers.size);
      all.add(numbers.get(trigram)!);
    }
  }
  return [...all];
}

const entry = (id: string, name: string): NameEntry => ({
  id,
  block: name.slice(0, 2),
  trigrams: trigrams(name),
});

const find = (entries: NameEntry[], limit = 10, exclude: string[] = []) =>
  similarNames(entries, { threshold: 0.6, limit, exclude: new Set(exclude) });

/** Every pair compared directly: what the index has to reproduce. */
function compareAll(entries: NameEntry[], limit: number) {
  const pairs = entries.flatMap((x, i) =>
    entries.slice(i + 1).flatMap((y) => {
      if (x.block !== y.block || x.trigrams.length === 0) return [];
      const shared = x.trigrams.filter((trigram) => y.trigrams.includes(trigram)).length;
      const score = Math.fround(shared / (x.trigrams.length + y.trigrams.length - shared));
      const [a, b] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
      return score >= Math.fround(0.6) ? [{ a, b, score }] : [];
    }),
  );
  pairs.sort((x, y) => y.score - x.score || (x.a + x.b < y.a + y.b ? -1 : 1));
  return pairs.slice(0, limit);
}

describe("similarNames", () => {
  it("finds similar names within a block, the smaller id first", async () => {
    const pairs = await find([
      entry("3", "example maria"),
      entry("1", "example maria"),
      entry("2", "example marie"),
      entry("4", "xexample maria"),
    ]);
    expect(pairs.map(({ a, b }) => [a, b])).toEqual([
      ["1", "3"],
      ["1", "2"],
      ["2", "3"],
    ]);
    expect(pairs[0]!.score).toBe(1);
  });

  it("leaves out excluded pairs and names without letters", async () => {
    expect(await find([entry("1", "anna berg"), entry("2", "anna berg")], 10, ["1:2"])).toEqual([]);
    expect(await find([entry("1", ""), entry("2", "")])).toEqual([]);
  });

  it("counts a score exactly at the threshold", async () => {
    const shared = [1, 2, 3];
    const pairs = await find([
      { id: "1", block: "x", trigrams: [...shared, 4] },
      { id: "2", block: "x", trigrams: [...shared, 5] },
    ]);
    expect(pairs).toEqual([{ a: "1", b: "2", score: Math.fround(0.6) }]);
  });

  it("returns the same pairs as comparing every name with every other one", async () => {
    // A small fixed random sequence: many near-identical names and equal scores.
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const syllables = ["an", "na", "be", "rg", "ma", "ri", "el", "so", " ", "le"];
    const entries = Array.from({ length: 400 }, (_, i) =>
      entry(
        String(i).padStart(4, "0"),
        `${["an", "be"][random(2)]}${Array.from({ length: 4 + random(4) }, () => syllables[random(syllables.length)]).join("")}`,
      ),
    );
    for (const limit of [1, 7, 200, 100_000]) {
      const expected = compareAll(entries, limit);
      expect(expected.length).toBeGreaterThan(0);
      expect(await find(entries, limit)).toEqual(expected);
    }
  });
});
