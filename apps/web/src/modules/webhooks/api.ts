import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateWebhook,
  UpdateWebhook,
  Webhook,
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryList,
  WebhookDeliveryStatus,
  WebhookList,
  WebhookWithSecret,
} from "@crm/shared/api/webhooks";
import { api } from "@/lib/api";

export const webhookKeys = {
  all: ["webhooks"] as const,
  list: () => ["webhooks", "list"] as const,
  detail: (id: string) => ["webhooks", "detail", id] as const,
  deliveries: (id: string, params: { page: number; status?: WebhookDeliveryStatus }) =>
    ["webhooks", "deliveries", id, params] as const,
  delivery: (deliveryId: string) => ["webhooks", "delivery", deliveryId] as const,
};

export function useWebhooks() {
  return useQuery({ queryKey: webhookKeys.list(), queryFn: () => api.get<WebhookList>("/webhooks") });
}

export function useWebhook(id: string) {
  return useQuery({ queryKey: webhookKeys.detail(id), queryFn: () => api.get<Webhook>(`/webhooks/${id}`) });
}

export function useDeliveries(id: string, params: { page: number; status?: WebhookDeliveryStatus }) {
  return useQuery({
    queryKey: webhookKeys.deliveries(id, params),
    queryFn: () =>
      api.get<WebhookDeliveryList>(`/webhooks/${id}/deliveries`, {
        page: params.page,
        pageSize: 25,
        status: params.status,
      }),
    placeholderData: keepPreviousData,
    // Pending deliveries change on their own.
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => item.status === "pending") ? 5000 : false,
  });
}

export function useDelivery(deliveryId: string | undefined) {
  return useQuery({
    queryKey: webhookKeys.delivery(deliveryId ?? ""),
    queryFn: () => api.get<WebhookDeliveryDetail>(`/webhooks/deliveries/${deliveryId}`),
    enabled: Boolean(deliveryId),
  });
}

function useInvalidate() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: webhookKeys.all });
}

export function useCreateWebhook() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: CreateWebhook) => api.post<WebhookWithSecret>("/webhooks", input),
    onSuccess: invalidate,
  });
}

export function useUpdateWebhook() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, ...input }: UpdateWebhook & { id: string }) =>
      api.patch<Webhook>(`/webhooks/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteWebhook() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ ok: true }>(`/webhooks/${id}`),
    onSuccess: invalidate,
  });
}

export function useRotateSecret() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.post<WebhookWithSecret>(`/webhooks/${id}/rotate-secret`),
    onSuccess: invalidate,
  });
}

export function useEnableWebhook() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.post<Webhook>(`/webhooks/${id}/enable`),
    onSuccess: invalidate,
  });
}

export function useSendTest() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.post<WebhookDelivery>(`/webhooks/${id}/test`),
    onSuccess: invalidate,
  });
}

export function useRedeliver() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (deliveryId: string) =>
      api.post<WebhookDelivery>(`/webhooks/deliveries/${deliveryId}/redeliver`),
    onSuccess: invalidate,
  });
}
