import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AccountSession, Me, UpdateMe } from "@crm/shared/api/me";
import { api } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { meQuery } from "@/hooks/use-me";

export const accountKeys = {
  sessions: ["account", "sessions"] as const,
  passkeys: ["account", "passkeys"] as const,
};

/** Saves name or preferences; the response replaces the cached person (`["me"]`). */
export function useUpdateMe() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMe) => api.patch<Me>("/me", input),
    onSuccess: (me) => client.setQueryData(meQuery.queryKey, me),
  });
}

export function useSessions() {
  return useQuery({
    queryKey: accountKeys.sessions,
    queryFn: () => api.get<{ items: AccountSession[] }>("/me/sessions").then((data) => data.items),
  });
}

export function useRevokeSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/me/sessions/${id}`),
    onSuccess: () => client.invalidateQueries({ queryKey: accountKeys.sessions }),
  });
}

export function useSignOutEverywhere() {
  return useMutation({ mutationFn: () => api.post<{ revoked: number }>("/me/sign-out-everywhere") });
}

export type Passkey = { id: string; name?: string | null; createdAt: Date | string; deviceType?: string };

/** Throws the authentication library's error message, so callers can `try`/`catch`. */
export async function unwrap<T>(promise: Promise<{ data: T | null; error: { message?: string } | null }>) {
  const result = await promise;
  if (result.error) throw new Error(result.error.message || "Something went wrong");
  return result.data as T;
}

export function usePasskeys() {
  return useQuery({
    queryKey: accountKeys.passkeys,
    queryFn: async () => (await unwrap(authClient.passkey.listUserPasskeys())) as Passkey[],
  });
}

/** Refreshes the signed-in person after a two-factor or password change. */
export function useRefreshMe() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: meQuery.queryKey });
}
