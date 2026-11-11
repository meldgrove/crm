import { queryOptions } from "@tanstack/react-query";
import type {
  BoardStagePage,
  Deal,
  DealBoard,
  DealMove,
  Pipeline,
  RelatedDeals,
  StageHistoryEntry,
} from "@crm/shared/api/deals";
import { api } from "@/lib/api";
import { itemsOf, recordKeys } from "@/lib/records";

/** Query keys of the deals module; everything starts with `deals` (or `pipelines`). */
export const dealKeys = {
  all: ["deals"] as const,
  detail: (id: string) => recordKeys.detail("deal", id),
  boards: ["deals", "board"] as const,
  board: (pipelineId: string, q: string, filter: string) =>
    ["deals", "board", pipelineId, q, filter] as const,
  history: (id: string) => ["deals", "history", id] as const,
  related: (kind: "contact" | "organization", id: string) => ["deals", "related", kind, id] as const,
};

export const pipelineKeys = { all: ["pipelines"] as const };

export const pipelinesQuery = queryOptions({
  queryKey: pipelineKeys.all,
  queryFn: async ({ signal }) => itemsOf<Pipeline>(await api.get("/pipelines", undefined, signal)),
  staleTime: 60_000,
});

export function dealQuery(id: string) {
  return queryOptions({
    queryKey: dealKeys.detail(id),
    queryFn: ({ signal }) => api.get<Deal>(`/deals/${id}`, undefined, signal),
  });
}

/** The board of a pipeline; `filter` is the JSON FilterState or "". */
export function boardQuery(pipelineId: string, q: string, filter: string) {
  return queryOptions({
    queryKey: dealKeys.board(pipelineId, q, filter),
    queryFn: ({ signal }) =>
      api.get<DealBoard>(
        "/deals/board",
        { pipelineId, q: q || undefined, filter: filter || undefined },
        signal,
      ),
  });
}

export function fetchStagePage(stageId: string, cursor: string, q: string, filter: string) {
  return api.get<BoardStagePage>(`/deals/board/stage/${stageId}`, {
    cursor,
    q: q || undefined,
    filter: filter || undefined,
  });
}

export function stageHistoryQuery(id: string) {
  return queryOptions({
    queryKey: dealKeys.history(id),
    queryFn: async ({ signal }) =>
      itemsOf<StageHistoryEntry>(await api.get(`/deals/${id}/history/stages`, undefined, signal)),
  });
}

export function relatedDealsQuery(kind: "contact" | "organization", id: string) {
  return queryOptions({
    queryKey: dealKeys.related(kind, id),
    queryFn: ({ signal }) =>
      api.get<RelatedDeals>(
        "/deals/related",
        kind === "contact" ? { contactId: id } : { organizationId: id },
        signal,
      ),
  });
}

export function moveDeal(id: string, body: DealMove) {
  return api.post<Deal>(`/deals/${id}/move`, body);
}

/** Core fields shown in a deal's details, in display order (when the catalog has them). */
export const DETAIL_FIELDS = [
  "amount",
  "currency",
  "probability",
  "weightedAmount",
  "expectedCloseDate",
  "closedAt",
  "organizationId",
  "stageChangedAt",
  "ownerId",
  "teamId",
  "tags",
  "description",
];
