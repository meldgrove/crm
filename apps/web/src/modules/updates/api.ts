import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { updatesResponseSchema, type UpdateChannel, type UpdatesResponse } from "@crm/shared/api/updates";
import { api, ApiError } from "@/lib/api";

/** Query keys of the updates module. */
export const updatesKeys = { status: () => ["updates", "status"] as const };

const NORMAL_INTERVAL_MS = 5 * 60_000;
const INSTALL_INTERVAL_MS = 2_000;

/**
 * The status of updates: on page load, every 5 minutes, and when the window
 * regains focus (at most once a minute); every 2 seconds while an
 * installation runs or this tab waits for one (`waiting`). Never checks for
 * new versions by itself.
 */
export function useUpdates(options: { waiting: boolean } = { waiting: false }) {
  return useQuery({
    queryKey: updatesKeys.status(),
    queryFn: ({ signal }) => api.get<UpdatesResponse>("/updates", undefined, signal),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      options.waiting || query.state.data?.updater?.installing ? INSTALL_INTERVAL_MS : NORMAL_INTERVAL_MS,
    refetchIntervalInBackground: options.waiting,
    retry: false,
  });
}

/**
 * POST to an updates route. A refusal of the update service (409) carries the
 * latest status: it goes into the cache, and the error has the service's reason.
 */
async function post(client: QueryClient, path: string, body: unknown): Promise<UpdatesResponse> {
  try {
    const response = await api.post<UpdatesResponse>(path, body);
    client.setQueryData(updatesKeys.status(), response);
    return response;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const parsed = updatesResponseSchema.safeParse(error.body);
      if (parsed.success) {
        client.setQueryData(updatesKeys.status(), parsed.data);
        throw new ApiError(409, "conflict", parsed.data.error ?? error.message);
      }
    }
    throw error;
  }
}

export function useCheckUpdates() {
  const client = useQueryClient();
  return useMutation({ mutationFn: () => post(client, "/updates/check", {}) });
}

export function useInstallUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => post(client, "/updates/install", { version }),
  });
}

export function useSetUpdateChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (channel: UpdateChannel) => post(client, "/updates/channel", { channel }),
  });
}
