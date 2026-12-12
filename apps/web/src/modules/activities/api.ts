import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  Activity,
  ActivityInput,
  ActivityPatch,
  ActivityType,
  Timeline,
} from "@crm/shared/api/activities";
import type { RecordType } from "@crm/shared/entities";
import { api } from "@/lib/api";

/** Query keys of the activities module. Invalidate `timeline(type, id)` after changes. */
export const activityKeys = {
  all: ["activities"] as const,
  timeline: (entityType: string, entityId: string) => ["activities", entityType, entityId] as const,
};

export type TimelineOptions = { types: ActivityType[]; includeContacts: boolean };

export function useTimeline(entityType: RecordType, entityId: string, options: TimelineOptions) {
  const include = entityType === "organization" && options.includeContacts;
  return useInfiniteQuery({
    queryKey: [...activityKeys.timeline(entityType, entityId), { types: options.types, include }],
    queryFn: ({ pageParam, signal }) =>
      api.get<Timeline>(
        "/activities",
        {
          entityType,
          entityId,
          cursor: pageParam,
          types: options.types.length > 0 ? options.types.join(",") : undefined,
          include: include ? "contacts" : undefined,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // Changing the filter keeps this record's entries until the new ones arrive.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === entityType && previousQuery.queryKey[2] === entityId
        ? previous
        : undefined,
  });
}

/** Invalidates the timeline of the record and of the entry's own record (a linked contact). */
function useInvalidate(entityType: string, entityId: string) {
  const queryClient = useQueryClient();
  return (activity?: Pick<Activity, "entityType" | "entityId">) => {
    void queryClient.invalidateQueries({ queryKey: activityKeys.timeline(entityType, entityId) });
    if (activity && (activity.entityType !== entityType || activity.entityId !== entityId)) {
      void queryClient.invalidateQueries({
        queryKey: activityKeys.timeline(activity.entityType, activity.entityId),
      });
    }
  };
}

export function useCreateActivity(entityType: string, entityId: string) {
  const invalidate = useInvalidate(entityType, entityId);
  return useMutation({
    mutationFn: (input: ActivityInput) => api.post<Activity>("/activities", input),
    onSuccess: () => invalidate(),
  });
}

export function useUpdateActivity(entityType: string, entityId: string) {
  const invalidate = useInvalidate(entityType, entityId);
  return useMutation({
    mutationFn: ({ activity, patch }: { activity: Activity; patch: ActivityPatch }) =>
      api.patch<Activity>(`/activities/${activity.id}`, patch),
    onSuccess: (_result, { activity }) => invalidate(activity),
  });
}

export function useDeleteActivity(entityType: string, entityId: string) {
  const invalidate = useInvalidate(entityType, entityId);
  return useMutation({
    mutationFn: (activity: Activity) =>
      api.delete<{ ok: true }>(
        activity.canRetract && activity.type === "meeting"
          ? `/meeting-activities/${activity.id}`
          : `/activities/${activity.id}`,
      ),
    onSuccess: (_result, activity) => invalidate(activity),
  });
}
