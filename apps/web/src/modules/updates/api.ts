import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { updatesResponseSchema, type UpdateChannel, type UpdatesResponse } from "@crm/shared/api/updates";
import { ApiError, apiError, errorMessage, sendRaw, SignInRedirectError } from "@/lib/api";
import { useT } from "@/i18n";
import { messages } from "./messages";
import type { InstallAnswer } from "./state";

/** Query keys of the updates module. */
export const updatesKeys = { status: () => ["updates", "status"] as const };

const NORMAL_INTERVAL_MS = 5 * 60_000;
const INSTALL_INTERVAL_MS = 2_000;
/** How long a status request may take; less when the reconciliation deadline of an attempt is nearer. */
const STATUS_TIMEOUT_MS = 10_000;
/** A status request gets at least this long, also at a deadline that has passed (on a later page load). */
const MIN_STATUS_TIMEOUT_MS = 1_000;
/** How long the install request may take (the CRM waits up to 10 s for the update service). */
const INSTALL_TIMEOUT_MS = 15_000;

/**
 * The session ended or no longer allows this: 401, 403, or a sign-in page of
 * a proxy in front of the CRM (a redirect or a web page instead of JSON).
 */
export function isAccessError(error: unknown): boolean {
  return (
    error instanceof SignInRedirectError ||
    (error instanceof ApiError && (error.status === 401 || error.status === 403))
  );
}

/** Query clients (one per page) whose status requests stopped after an access error. */
const stoppedClients = new WeakSet<QueryClient>();

/**
 * Whether automatic status requests stopped for the rest of the page after
 * 401, 403 or a sign-in redirect; a followed installation is kept for a later
 * page load.
 */
export function useStatusStopped(): boolean {
  return stoppedClients.has(useQueryClient());
}

/** Runs `call` with a signal that also aborts after `ms`; then it throws an Error with `message`. */
async function withTimeout<T>(
  signal: AbortSignal | undefined,
  ms: number,
  message: string,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", abort);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  try {
    return await call(controller.signal);
  } catch (error) {
    throw timedOut ? new Error(message) : error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** The ApiError of an answer that is not a status: the route's `error`, or the API's error. */
function failure(status: number, data: unknown): ApiError {
  const parsed = updatesResponseSchema.safeParse(data);
  if (!parsed.success) return apiError(status, data);
  const message = parsed.data.error ?? `Request failed (${status})`;
  return new ApiError(
    status,
    status === 409 ? "conflict" : "update_service",
    message,
    undefined,
    parsed.data,
  );
}

/**
 * The status of updates: on page load, every 5 minutes, and when the window
 * regains focus (at most once a minute); every 2 seconds while this tab
 * follows an installation (`waiting`). Each request has a timeout, at most the
 * time left until `deadline` (epoch ms) when one is set. After 401, 403 or a
 * sign-in redirect, no automatic request (interval, focus, reconnect, mount)
 * runs again on this page. Never checks for new versions by itself.
 */
export function useUpdates(options: { waiting?: boolean; deadline?: number | null } = {}) {
  const client = useQueryClient();
  const t = useT(messages);
  const deadline = options.deadline ?? null;
  return useQuery({
    queryKey: updatesKeys.status(),
    queryFn: async ({ signal }) => {
      const left = deadline === null ? STATUS_TIMEOUT_MS : deadline - Date.now();
      const timeout = Math.max(MIN_STATUS_TIMEOUT_MS, Math.min(STATUS_TIMEOUT_MS, left));
      try {
        const answer = await withTimeout(signal, timeout, t("noAnswer"), (bounded) =>
          sendRaw("GET", "/updates", { signal: bounded }),
        );
        const parsed = updatesResponseSchema.safeParse(answer.data);
        if (answer.status !== 200 || !parsed.success) throw failure(answer.status, answer.data);
        return parsed.data;
      } catch (error) {
        if (isAccessError(error)) stoppedClients.add(client);
        throw error;
      }
    },
    // A function, so that every observer of the page reads the stop when it would fetch.
    enabled: () => !stoppedClients.has(client),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: options.waiting ? INSTALL_INTERVAL_MS : NORMAL_INTERVAL_MS,
    refetchIntervalInBackground: options.waiting ?? false,
    retry: false,
  });
}

/**
 * POST to an updates route. A refusal of the update service (409) carries the
 * latest status: it goes into the cache, and the error has the service's
 * reason, as has the error of a failure of the service (5xx).
 */
async function post(client: QueryClient, path: string, body: unknown): Promise<UpdatesResponse> {
  const answer = await sendRaw("POST", path, { body });
  const parsed = updatesResponseSchema.safeParse(answer.data);
  if (answer.status >= 200 && answer.status < 300 && parsed.success) {
    client.setQueryData(updatesKeys.status(), parsed.data);
    return parsed.data;
  }
  if (answer.status === 409 && parsed.success) client.setQueryData(updatesKeys.status(), parsed.data);
  throw failure(answer.status, answer.data);
}

export function useCheckUpdates() {
  const client = useQueryClient();
  return useMutation({ mutationFn: () => post(client, "/updates/check", {}) });
}

/**
 * Asks to install `version`. Never throws: the answer is accepted (202, also
 * when its body cannot be read), refused (4xx; a 409 with the latest status),
 * or unclear (no update service answered, a network error, a timeout, an
 * unreadable answer or a 5xx): the installation may have started.
 */
export function useInstallUpdate() {
  const client = useQueryClient();
  const t = useT(messages);
  return useMutation({
    mutationFn: async (version: string): Promise<InstallAnswer> => {
      let answer: { status: number; data: unknown };
      try {
        answer = await withTimeout(undefined, INSTALL_TIMEOUT_MS, t("noAnswer"), (signal) =>
          sendRaw("POST", "/updates/install", { body: { version }, signal }),
        );
      } catch (error) {
        return { kind: "unclear", error: errorMessage(error) };
      }
      const parsed = updatesResponseSchema.safeParse(answer.data);
      const response = parsed.success ? parsed.data : null;
      if (answer.status === 202) {
        if (response?.updater) client.setQueryData(updatesKeys.status(), response);
        return { kind: "accepted", response };
      }
      if (answer.status >= 400 && answer.status < 500) {
        if (response?.updater) client.setQueryData(updatesKeys.status(), response);
        return { kind: "refused", error: failure(answer.status, answer.data).message, response };
      }
      if (answer.status === 200 && response) client.setQueryData(updatesKeys.status(), response);
      return { kind: "unclear", error: response?.error ?? failure(answer.status, answer.data).message };
    },
  });
}

export function useSetUpdateChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (channel: UpdateChannel) => post(client, "/updates/channel", { channel }),
  });
}
