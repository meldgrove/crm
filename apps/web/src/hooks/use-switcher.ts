import { useQuery } from "@tanstack/react-query";
import type { ApplicationLink } from "@meldgrove/ui/app-frame";
import type { SwitchStatus } from "@crm/shared/api/switcher";
import { useMe } from "@/hooks/use-me";
import { api } from "@/lib/api";

// A separate, non-blocking request. Never fall back to a cached link on a
// failed or paused check, across people, or when returning to the app.
export function useSwitcher() {
  const id = useMe().user.id;
  return useQuery({
    queryKey: ["app-switch", id],
    queryFn: ({ signal }) => api.get<SwitchStatus>("/switcher", undefined, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => (query.state.data?.connected ? 30_000 : false),
  });
}
export function useApplications(): ApplicationLink[] {
  const query = useSwitcher();
  const target = query.isSuccess && query.fetchStatus === "idle" ? query.data.target : null;
  return target ? [{ id: target.id, name: target.label, origin: target.href }] : [];
}
