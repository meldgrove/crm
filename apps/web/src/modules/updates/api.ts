import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { updatesResponseSchema, type UpdateChannel, type UpdatesResponse } from "@crm/shared/api/updates";
import { api, ApiError, errorMessage } from "@/lib/api";
import type { InstallAnswer } from "./state";

/** Query keys of the updates module. */
export const updatesKeys = { status: () => ["updates", "status"] as const };

const NORMAL_INTERVAL_MS = 5 * 60_000;
const INSTALL_INTERVAL_MS = 2_000;

/** The session ended or no longer allows this (401, 403): polling stops until the next page load. */
export function isAccessError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

/**
 * The status of updates: on page load, every 5 minutes, and when the window
 * regains focus (at most once a minute); every 2 seconds while this tab
 * follows an installation (`waiting`). Stops after 401 or 403. Never checks
 * for new versions by itself.
 */
export function useUpdates(options: { waiting: boolean } = { waiting: false }) {
  return useQuery({
    queryKey: updatesKeys.status(),
    queryFn: ({ signal }) => api.get<UpdatesResponse>("/updates", undefined, signal),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      isAccessError(query.state.error) ? false : options.waiting ? INSTALL_INTERVAL_MS : NORMAL_INTERVAL_MS,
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
        throw new ApiError(409, "conflict", parsed.data.error ?? error.message, undefined, parsed.data);
      }
    }
    throw error;
  }
}

export function useCheckUpdates() {
  const client = useQueryClient();
  return useMutation({ mutationFn: () => post(client, "/updates/check", {}) });
}

/**
 * Asks to install `version`. Never throws: the answer is accepted (202),
 * refused (409 with the latest status, or another 4xx), or unclear (no update
 * service answered, a network error, a timeout or a 5xx): the installation
 * may have started.
 */
export function useInstallUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (version: string): Promise<InstallAnswer> => {
      try {
        const response = await post(client, "/updates/install", { version });
        return response.reachable && response.updater
          ? { kind: "accepted", response }
          : { kind: "unclear", error: response.error };
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          const parsed = error.status === 409 ? updatesResponseSchema.safeParse(error.body) : null;
          return { kind: "refused", error: error.message, response: parsed?.success ? parsed.data : null };
        }
        return { kind: "unclear", error: errorMessage(error) };
      }
    },
  });
}

export function useSetUpdateChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (channel: UpdateChannel) => post(client, "/updates/channel", { channel }),
  });
}
