import { parseListSearch, type ListSearch } from "@/lib/records";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/deals` search params: the list's, plus the mode (board unless `list`) and the pipeline. */
export type DealsSearch = ListSearch & { mode?: "list"; pipelineId?: string };

export function parseDealsSearch(raw: Record<string, unknown>): DealsSearch {
  const search: DealsSearch = parseListSearch(raw);
  if (raw.mode === "list") search.mode = "list";
  if (typeof raw.pipelineId === "string" && UUID.test(raw.pipelineId)) search.pipelineId = raw.pipelineId;
  return search;
}
