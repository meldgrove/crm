import type { SearchResult as RecordResult, SearchType } from "@crm/shared/api/search";
import type { SearchResult } from "@meldgrove/ui/app-frame";
import { api } from "@/lib/api";
import { recordPath } from "@/lib/records";

/** Results per record type; the server returns the best of every type first. */
const LIMIT = 10;

/**
 * Records for the frame's search: contacts, organizations, deals, events,
 * meetings and segments the person can see (the server leaves out the rest),
 * best first. From 2 characters on, as the search always did.
 */
export async function findRecords(
  query: string,
  signal: AbortSignal,
  kind: (type: SearchType) => string,
): Promise<SearchResult[]> {
  if (query.trim().length < 2) return [];
  const { results } = await api.get<{ results: RecordResult[] }>(
    "/search",
    { q: query, limit: LIMIT },
    signal,
  );
  return results.map((result) => ({
    href: recordPath(result.type, result.id),
    // The detail tells records with the same name apart: an email address, a city, a date.
    title: result.subtitle ? `${result.title} · ${result.subtitle}` : result.title,
    kind: kind(result.type),
  }));
}
