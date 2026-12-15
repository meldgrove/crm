import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListResponse } from "@crm/shared/api/common";
import type {
  Mailing,
  MailingAudienceInput,
  MailingAudiencePreview,
  MailingCreate,
  MailingListQuery,
  MailingPatch,
  MailingPreview,
  MailingPreviewInput,
  MailingRecipient,
  MailingRecipientsQuery,
  MailingRetryResult,
  MailingSendInput,
  MailingSummary,
  MailingTestInput,
  MailingTestResult,
} from "@crm/shared/api/mailings";
import { api } from "@/lib/api";

/** Query keys of the mailings module. */
export const mailingKeys = {
  all: ["mailings"] as const,
  list: (query: Partial<MailingListQuery>) => ["mailings", "list", query] as const,
  detail: (id: string) => ["mailings", "detail", id] as const,
  recipients: (id: string, query: Partial<MailingRecipientsQuery>) =>
    ["mailings", "recipients", id, query] as const,
  audience: (id: string, audience: MailingAudienceInput | null) =>
    ["mailings", "audience", id, JSON.stringify(audience)] as const,
};

/** While something is sending, lists and reports refresh by themselves. */
const LIVE_INTERVAL = 3000;

export function useMailings(query: Partial<MailingListQuery>) {
  return useQuery({
    queryKey: mailingKeys.list(query),
    queryFn: ({ signal }) => api.get<ListResponse<MailingSummary>>("/mailings", { ...query }, signal),
    placeholderData: keepPreviousData,
    refetchInterval: (current) =>
      current.state.data?.items.some((item) => item.status === "sending") ? LIVE_INTERVAL * 2 : false,
  });
}

export function useMailing(id: string) {
  return useQuery({
    queryKey: mailingKeys.detail(id),
    queryFn: ({ signal }) => api.get<Mailing>(`/mailings/${id}`, undefined, signal),
    refetchInterval: (current) => (current.state.data?.status === "sending" ? LIVE_INTERVAL : false),
  });
}

export function useMailingRecipients(id: string, query: Partial<MailingRecipientsQuery>, live: boolean) {
  return useQuery({
    queryKey: mailingKeys.recipients(id, query),
    queryFn: ({ signal }) =>
      api.get<ListResponse<MailingRecipient>>(`/mailings/${id}/recipients`, { ...query }, signal),
    placeholderData: keepPreviousData,
    refetchInterval: live ? LIVE_INTERVAL : false,
  });
}

/** Live recipient counts of an audience (saved or being edited). */
export function useAudiencePreview(id: string, audience: MailingAudienceInput | null, enabled = true) {
  return useQuery({
    queryKey: mailingKeys.audience(id, audience),
    queryFn: () => api.post<MailingAudiencePreview>(`/mailings/${id}/audience-preview`, { audience }),
    placeholderData: keepPreviousData,
    enabled: enabled && audience !== null,
    retry: false,
  });
}

function useInvalidate() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: mailingKeys.all });
}

export function useCreateMailing() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: MailingCreate) => api.post<Mailing>("/mailings", input),
    onSuccess: invalidate,
  });
}

export function useUpdateMailing(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: MailingPatch) => api.patch<Mailing>(`/mailings/${id}`, input),
    onSuccess: (mailing) => {
      client.setQueryData(mailingKeys.detail(id), mailing);
      void client.invalidateQueries({ queryKey: ["mailings", "list"] });
    },
  });
}

export function useDeleteMailing() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/mailings/${id}`),
    // Refresh the lists, but not the deleted mailing's own queries: its page is still open
    // until the app navigates away, and refetching them would only answer 404.
    onSuccess: (_result, id) =>
      client.invalidateQueries({
        queryKey: mailingKeys.all,
        predicate: (query) => !query.queryKey.includes(id),
      }),
  });
}

export function useSendMailing(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: MailingSendInput) => api.post<Mailing>(`/mailings/${id}/send`, input),
    onSuccess: invalidate,
  });
}

export function useCancelMailing(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => api.post<Mailing>(`/mailings/${id}/cancel`),
    onSuccess: invalidate,
  });
}

/** A mailing that failed before it started becomes a draft again. */
export function useBackToDraft(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => api.post<Mailing>(`/mailings/${id}/back-to-draft`),
    onSuccess: invalidate,
  });
}

export function useRetryFailed(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => api.post<MailingRetryResult>(`/mailings/${id}/retry-failed`),
    onSuccess: invalidate,
  });
}

export function useTestMailing(id: string) {
  return useMutation({
    mutationFn: (input: MailingTestInput) => api.post<MailingTestResult>(`/mailings/${id}/test`, input),
  });
}

export function useMailingPreview() {
  return useMutation({
    mutationFn: (input: MailingPreviewInput) => api.post<MailingPreview>("/mailings/preview", input),
  });
}
