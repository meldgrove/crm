import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MarkRead, MarkReadResult, NotificationList, UnreadCount } from "@crm/shared/api/notifications";
import { api } from "@/lib/api";

export const notificationKeys = {
  all: ["notifications"] as const,
  unreadCount: ["notifications", "unread-count"] as const,
  list: ["notifications", "list"] as const,
};

/** Polls the unread count every minute while the tab is visible. */
export function useUnreadCount() {
  return useQuery({
    queryKey: notificationKeys.unreadCount,
    queryFn: ({ signal }) => api.get<UnreadCount>("/notifications/unread-count", undefined, signal),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
  });
}

export function useNotifications(enabled: boolean) {
  return useInfiniteQuery({
    queryKey: notificationKeys.list,
    queryFn: ({ pageParam, signal }) =>
      api.get<NotificationList>("/notifications", { cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled,
    refetchInterval: 60_000,
    staleTime: 0,
  });
}

export function useMarkRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: MarkRead) => api.post<MarkReadResult>("/notifications/read", input),
    onSuccess: (result) => {
      queryClient.setQueryData<UnreadCount>(notificationKeys.unreadCount, {
        unreadCount: result.unreadCount,
      });
      void queryClient.invalidateQueries({ queryKey: notificationKeys.list });
    },
  });
}
