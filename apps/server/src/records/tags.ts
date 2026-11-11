import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { tags } from "../db/schema";
import { param } from "./sql";

/** Trimmed tag names without blanks and case-insensitive repeats, in input order. */
export function cleanTagNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    const lower = name.toLowerCase();
    if (!name || seen.has(lower)) continue;
    seen.add(lower);
    result.push(name);
  }
  return result;
}

/**
 * Makes sure every tag exists in the tags table and returns the names as
 * records should store them: the existing spelling of a tag wins, so
 * "climate" becomes "Climate" when that tag exists.
 */
export async function ensureTags(db: DbOrTx, names: readonly string[]): Promise<string[]> {
  const cleaned = cleanTagNames(names);
  if (cleaned.length === 0) return [];
  await db
    .insert(tags)
    .values(cleaned.map((name) => ({ name })))
    .onConflictDoNothing();
  const rows = await db
    .select({ name: tags.name })
    .from(tags)
    .where(sql`lower(${tags.name}) = any(${param.textArray(cleaned.map((name) => name.toLowerCase()))})`);
  const canonical = new Map(rows.map((row) => [row.name.toLowerCase(), row.name]));
  return cleaned.map((name) => canonical.get(name.toLowerCase()) ?? name);
}
