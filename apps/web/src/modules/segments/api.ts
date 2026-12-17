import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListResponse } from "@crm/shared/api/common";
import type {
  ContactSegments,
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
import { api } from "@/lib/api";

/** Query keys of the segments module. */
export const segmentKeys = {
  all: ["segments"] as const,
  list: (query: Partial<SegmentListQuery>) => ["segments", "list", query] as const,
  detail: (id: string) => ["segments", "detail", id] as const,
  contact: (id: string, version: number) => ["segments", "contact", id, version] as const,
  members: (id: string, query: Partial<SegmentMembersQuery>) => ["segments", "members", id, query] as const,
  preview: (filters: FilterState) => ["segments", "preview", JSON.stringify(filters)] as const,
  usage: (id: string) => ["segments", "usage", id] as const,
};

export function useSegments(query: Partial<SegmentListQuery>) {
  return useQuery({
    queryKey: segmentKeys.list(query),
    queryFn: ({ signal }) => api.get<ListResponse<Segment>>("/segments", { ...query }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useSegment(id: string | null) {
  return useQuery({
    queryKey: segmentKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<SegmentDetail>(`/segments/${id}`, undefined, signal),
    enabled: !!id,
  });
}

/** Editing a contact can change which dynamic groups it belongs to. */
export function useContactSegments(id: string, version: number) {
  return useQuery({
    queryKey: segmentKeys.contact(id, version),
    queryFn: ({ signal }) => api.get<ContactSegments>(`/contacts/${id}/segments`, undefined, signal),
    staleTime: 0,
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
    staleTime: 0,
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

/** Adds or removes contacts of a static segment. */
export function useChangeMembers() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({
      segmentId,
      change,
      contactIds,
    }: {
      segmentId: string;
      change: "add" | "remove";
      contactIds: string[];
    }) =>
      change === "add"
        ? api.post<SegmentMembersResult>(`/segments/${segmentId}/members`, { contactIds })
        : api.delete<SegmentMembersResult>(`/segments/${segmentId}/members`, { contactIds }),
    onSuccess: invalidate,
  });
}
