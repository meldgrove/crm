import { queryOptions } from "@tanstack/react-query";
import type { Dashboard } from "@crm/shared/api/dashboard";
import { api } from "@/lib/api";

export const dashboardQuery = queryOptions({
  queryKey: ["dashboard"] as const,
  queryFn: ({ signal }) => api.get<Dashboard>("/dashboard", undefined, signal),
  staleTime: 30_000,
});
