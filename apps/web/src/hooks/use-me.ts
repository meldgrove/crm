import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { roleAtLeast, type Role } from "@crm/shared/roles";
import type { Me } from "@crm/shared/api/me";
import { createFormatter } from "@crm/shared/format";
import { useMemo } from "react";
import { api } from "@/lib/api";

export const meQuery = { queryKey: ["me"] as const, queryFn: () => api.get<Me>("/me"), staleTime: 60_000 };

/** The signed-in person. Only use inside the signed-in app (the layout loads it first). */
export function useMe(): Me {
  return useSuspenseQuery(meQuery).data;
}

/** The signed-in person, or undefined while loading or signed out. */
export function useMaybeMe(): Me | undefined {
  return useQuery({ ...meQuery, retry: false }).data;
}

export function useHasRole(role: Role): boolean {
  return roleAtLeast(useMe().user.role, role);
}

/** Formats dates, times and numbers with the person's preferences. */
export function useFormatter() {
  const { preferences } = useMe();
  return useMemo(() => createFormatter(preferences), [preferences]);
}
