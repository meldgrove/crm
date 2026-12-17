import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
    },
    mutations: { retry: false },
  },
});

/**
 * After a sign-in: drops what the tab still holds from before. An expired
 * session leaves its data in the cache, and the next person to sign in may
 * be somebody else. What the sign-in page itself shows is read again.
 */
export async function startSession() {
  queryClient.removeQueries({ type: "inactive" });
  await queryClient.invalidateQueries();
}
