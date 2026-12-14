import { appIcons } from "@/app-icons";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AuthConfig } from "@crm/shared/api/setup";
import { SignInPage } from "@meldgrove/ui/sign-in-page";
import { api } from "@/lib/api";
import { REPOSITORY_URL } from "@/lib/repository";
import { useT } from "@/i18n";
import { authMessages } from "./messages";

export const authConfigQuery = {
  queryKey: ["auth-config"] as const,
  queryFn: () => api.get<AuthConfig>("/auth-config"),
  staleTime: 60_000,
};

export function useAuthConfig() {
  return useQuery(authConfigQuery).data;
}

/**
 * Signed-out pages (sign-in, two-factor, setup, password, invitation): the
 * Meldgrove sign-in layout, with what the CRM is for beside the form. The
 * root route provides the browser's language. `organization` adds "With the
 * account of …" when there is no description.
 */
export function AuthLayout(props: {
  title: ReactNode;
  description?: ReactNode;
  organization?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const t = useT(authMessages);
  return (
    <SignInPage
      app={{ name: "CRM", icon: appIcons.crm }}
      tagline={t("tagline")}
      organization={props.organization}
      repositoryUrl={REPOSITORY_URL}
      title={props.title}
      description={props.description}
    >
      {props.children}
      {props.footer ? <div className="text-muted-foreground text-center text-sm">{props.footer}</div> : null}
    </SignInPage>
  );
}
