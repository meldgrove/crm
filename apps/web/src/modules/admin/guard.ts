import { roleAtLeast } from "@crm/shared/roles";
import { notFound } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { meQuery } from "@/hooks/use-me";

/** `beforeLoad` of admin pages: other roles see "not found" (the server enforces it too). */
export async function requireAdminPage({ context }: { context: { queryClient: QueryClient } }) {
  const me = await context.queryClient.ensureQueryData(meQuery);
  if (!roleAtLeast(me.user.role, "admin")) throw notFound();
}

export async function requireSuperadminPage({ context }: { context: { queryClient: QueryClient } }) {
  const me = await context.queryClient.ensureQueryData(meQuery);
  if (me.user.role !== "superadmin") throw notFound();
}
