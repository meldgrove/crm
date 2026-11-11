import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AuthConfig } from "@crm/shared/api/setup";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";

export const authConfigQuery = {
  queryKey: ["auth-config"] as const,
  queryFn: () => api.get<AuthConfig>("/auth-config"),
  staleTime: 60_000,
};

export function useAuthConfig() {
  return useQuery(authConfigQuery).data;
}

/** Signed-out pages: a centered card (the root route provides the browser's language). */
export function AuthLayout(props: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="bg-muted/40 flex min-h-svh items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">
              <h1>{props.title}</h1>
            </CardTitle>
            {props.description ? <CardDescription>{props.description}</CardDescription> : null}
          </CardHeader>
          <CardContent>{props.children}</CardContent>
        </Card>
        {props.footer ? (
          <div className="text-muted-foreground text-center text-sm">{props.footer}</div>
        ) : null}
      </div>
    </main>
  );
}
