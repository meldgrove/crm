import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AccountSession, Me, UpdateMe } from "@crm/shared/api/me";
import type { Theme } from "@crm/shared/preferences";
import { api, errorMessage } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { meQuery, useMe } from "@/hooks/use-me";

export const accountKeys = {
  sessions: ["account", "sessions"] as const,
  passkeys: ["account", "passkeys"] as const,
};

function withTheme(me: Me, theme: Theme): Me {
  return { ...me, preferences: { ...me.preferences, theme } };
}

const THEME_MUTATION = ["me", "theme"] as const;

/** Saves name or preferences; the response replaces the cached person (`["me"]`). */
export function useUpdateMe() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMe) => api.patch<Me>("/me", input),
    onSuccess: (me, input) =>
      client.setQueryData<Me>(meQuery.queryKey, (current) =>
        // The appearance saves on its own (useSavedTheme), maybe still on its way: an answer
        // to another change keeps the one shown.
        current && input.preferences?.theme === undefined ? withTheme(me, current.preferences.theme) : me,
      ),
  });
}

/**
 * The person's appearance, saved with their other preferences (`PATCH /me`),
 * for the user menu and the Appearance card. A choice applies at once and is
 * saved in the background; one that fails to save is undone with a message.
 */
export function useSavedTheme(): [Theme, (theme: Theme) => void] {
  const me = useMe();
  const client = useQueryClient();
  const save = useMutation({
    mutationKey: THEME_MUTATION,
    // One after the other, so the last choice is the one the server keeps.
    scope: { id: THEME_MUTATION.join(".") },
    mutationFn: (theme: Theme) => api.patch<Me>("/me", { preferences: { theme } }),
    onMutate: async (theme) => {
      await client.cancelQueries({ queryKey: meQuery.queryKey });
      const previous = client.getQueryData<Me>(meQuery.queryKey)?.preferences.theme;
      client.setQueryData<Me>(meQuery.queryKey, (current) => current && withTheme(current, theme));
      return { previous };
    },
    onSuccess: (_me, theme) => {
      // The last choice saved: keep it, also if the person was reloaded meanwhile.
      if (client.isMutating({ mutationKey: THEME_MUTATION }) <= 1) {
        client.setQueryData<Me>(meQuery.queryKey, (current) => current && withTheme(current, theme));
      }
    },
    onError: (error, theme, context) => {
      // Undo it unless the person chose another one meanwhile.
      client.setQueryData<Me>(meQuery.queryKey, (current) =>
        current && context?.previous && current.preferences.theme === theme
          ? withTheme(current, context.previous)
          : current,
      );
      toast.error(errorMessage(error));
    },
  });
  return [me.preferences.theme, (theme) => save.mutate(theme)];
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
