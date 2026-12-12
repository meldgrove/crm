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
import { api, apiUrl, ApiError } from "@/lib/api";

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

/** Downloads the full JSON export (a POST, so links on other sites can't start one). */
export async function downloadFullExport(): Promise<void> {
  const response = await fetch(apiUrl("/exports/full"), {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    let error: { code?: string; message?: string } | undefined;
    try {
      error = ((await response.json()) as { error?: typeof error }).error;
    } catch {
      error = undefined;
    }
    throw new ApiError(
      response.status,
      error?.code ?? "internal_error",
      error?.message ?? `Request failed (${response.status})`,
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const name =
    /filename="?([^";]+)"?/i.exec(disposition)?.[1] ??
    `crm-export-${new Date().toISOString().slice(0, 10)}.json`;
  saveFile(blob, name);
}

/** Offers a blob as a file download. */
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
