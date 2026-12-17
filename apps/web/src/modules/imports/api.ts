import { queryOptions } from "@tanstack/react-query";
import type {
  ImportCommit,
  ImportFields,
  ImportResult,
  ImportReview,
  ImportRun,
  ImportRunFinish,
  ImportRunList,
  ImportRunStart,
  ImportType,
} from "@crm/shared/api/imports";
import { api } from "@/lib/api";

export const importKeys = {
  all: ["imports"] as const,
  fields: (type: ImportType, repeat: boolean) => ["imports", "fields", type, repeat] as const,
  runs: ["imports", "runs"] as const,
};

export function importFieldsQuery(type: ImportType, repeat: boolean) {
  return queryOptions({
    queryKey: importKeys.fields(type, repeat),
    queryFn: ({ signal }) =>
      api.get<ImportFields>(`/imports/${type}/fields`, repeat ? { repeat } : undefined, signal),
    // The mapping must use the current fields: refetch whenever the wizard opens.
    staleTime: 0,
  });
}

export const importRunsQuery = queryOptions({
  queryKey: importKeys.runs,
  queryFn: ({ signal }) => api.get<ImportRunList>("/imports/runs", undefined, signal),
});

export const reviewBatch = (type: ImportType, body: ImportReview) =>
  api.post<ImportResult>(`/imports/${type}/review`, body);

export const commitBatch = (type: ImportType, body: ImportCommit) =>
  api.post<ImportResult>(`/imports/${type}/commit`, body);

export const startRun = (body: ImportRunStart) => api.post<ImportRun>("/imports/runs", body);

export const finishRun = (id: string, body: ImportRunFinish) =>
  api.post<ImportRun>(`/imports/runs/${id}/finish`, body);
