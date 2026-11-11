import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListResponse } from "@crm/shared/api/common";
import type {
  Segment,
  SegmentCreate,
  SegmentDetail,
  SegmentListQuery,
  SegmentMember,
  SegmentMembersQuery,
  SegmentMembersResult,
  SegmentPatch,
  SegmentPreview,
  SegmentSnapshotInput,
  SegmentUsage,
} from "@crm/shared/api/segments";
import type { FilterState } from "@crm/shared/filters";
import { ApiError, api, apiUrl } from "@/lib/api";

/** Query keys of the segments module. */
export const segmentKeys = {
  all: ["segments"] as const,
  list: (query: Partial<SegmentListQuery>) => ["segments", "list", query] as const,
  detail: (id: string) => ["segments", "detail", id] as const,
  members: (id: string, query: Partial<SegmentMembersQuery>) => ["segments", "members", id, query] as const,
  preview: (filters: FilterState) => ["segments", "preview", JSON.stringify(filters)] as const,
  usage: (id: string) => ["segments", "usage", id] as const,
};

export function useSegments(query: Partial<SegmentListQuery>, enabled = true) {
  return useQuery({
    queryKey: segmentKeys.list(query),
    queryFn: ({ signal }) => api.get<ListResponse<Segment>>("/segments", { ...query }, signal),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useSegment(id: string) {
  return useQuery({
    queryKey: segmentKeys.detail(id),
    queryFn: ({ signal }) => api.get<SegmentDetail>(`/segments/${id}`, undefined, signal),
  });
}

export function useSegmentMembers(id: string, query: Partial<SegmentMembersQuery>, enabled = true) {
  return useQuery({
    queryKey: segmentKeys.members(id, query),
    queryFn: ({ signal }) =>
      api.get<ListResponse<SegmentMember>>(`/segments/${id}/members`, { ...query }, signal),
    placeholderData: keepPreviousData,
    enabled,
    retry: false,
  });
}

/** Count and first matches of a filter (dynamic segment editor). */
export function useSegmentPreview(filters: FilterState, enabled = true) {
  return useQuery({
    queryKey: segmentKeys.preview(filters),
    queryFn: () => api.post<SegmentPreview>("/segments/preview", { filters }),
    placeholderData: keepPreviousData,
    enabled,
    retry: false,
  });
}

export function useSegmentUsage(id: string) {
  return useQuery({
    queryKey: segmentKeys.usage(id),
    queryFn: ({ signal }) => api.get<SegmentUsage>(`/segments/${id}/usage`, undefined, signal),
  });
}

function useInvalidate() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: segmentKeys.all });
}

export function useCreateSegment() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: SegmentCreate) => api.post<SegmentDetail>("/segments", input),
    onSuccess: invalidate,
  });
}

export function useUpdateSegment(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: SegmentPatch) => api.patch<SegmentDetail>(`/segments/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteSegment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/segments/${id}`),
    // Refresh the lists, but not the deleted segment's own queries: its page is still open
    // until the app navigates away, and refetching them would only answer 404.
    onSuccess: (_result, id) =>
      client.invalidateQueries({
        queryKey: segmentKeys.all,
        predicate: (query) => !query.queryKey.includes(id),
      }),
  });
}

export function useSnapshotSegment(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: SegmentSnapshotInput) => api.post<SegmentDetail>(`/segments/${id}/snapshot`, input),
    onSuccess: invalidate,
  });
}

/** `DELETE` with a JSON body (the shared client sends none). */
async function deleteWithBody<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(apiUrl(path), {
    method: "DELETE",
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as
    (T & { error?: { code?: string; message?: string; fields?: Record<string, string[]> } }) | null;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error?.code ?? "internal_error",
      data?.error?.message ?? `Request failed (${response.status})`,
      data?.error?.fields,
    );
  }
  return data as T;
}

/** Adds or removes contacts of a static segment. */
export function useChangeMembers(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ change, contactIds }: { change: "add" | "remove"; contactIds: string[] }) =>
      change === "add"
        ? api.post<SegmentMembersResult>(`/segments/${id}/members`, { contactIds })
        : deleteWithBody<SegmentMembersResult>(`/segments/${id}/members`, { contactIds }),
    onSuccess: invalidate,
  });
}

/** Adds contacts to any static segment (the contact list's bulk action). */
export function useAddToSegment() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ segmentId, contactIds }: { segmentId: string; contactIds: string[] }) =>
      api.post<SegmentMembersResult>(`/segments/${segmentId}/members`, { contactIds }),
    onSuccess: invalidate,
  });
}
