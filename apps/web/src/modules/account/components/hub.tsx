import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import type { HubConnections, HubConsent, HubDecision, HubRedirect } from "@crm/shared/api/hub";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { hubMessages } from "../messages";

export function HubConsentPage({ requestId }: { requestId: string }) {
  const t = useT(hubMessages);
  const me = useMe();
  const consent = useQuery({
    queryKey: ["account", "hub-consent", me.user.id, requestId],
    queryFn: () => api.get<HubConsent>("/me/hub/consent/" + encodeURIComponent(requestId)),
    enabled: !me.security.twoFactorRequired,
    retry: false,
    gcTime: 0,
  });
  const decision = useMutation({
    mutationFn: (body: HubDecision) => api.post<HubRedirect>("/me/hub/consent", body),
    gcTime: 0,
    onSuccess: ({ redirect }) => window.location.replace(redirect),
    onError: (cause) => toast.error(errorMessage(cause)),
  });
  if (consent.isPending) return <LoadingState />;
  if (consent.isError)
    return (
      <Page>
        <p role="alert">{t("expired")}</p>
      </Page>
    );
  const { hubOrigin, crmOrigin, account, proof } = consent.data;
  const busy = decision.isPending || decision.isSuccess;
  return (
    <Page className="max-w-2xl">
      <PageHeader title={t("title")} description={t("introduction")} />
      <Card>
        <CardContent className="grid gap-5">
          <dl className="grid gap-4 [overflow-wrap:anywhere]">
            <div>
              <dt className="text-muted-foreground text-sm">{t("account")}</dt>
              <dd className="font-medium">
                {account.name} ({account.email})
              </dd>
              <dd>{crmOrigin}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-sm">{t("destination")}</dt>
              <dd className="font-medium">{hubOrigin}</dd>
            </div>
          </dl>
          <div className="grid gap-2 text-sm">
            <p>{t(consent.data.followUps ? "combined" : "permission")}</p>
            <p>{t("personal")}</p>
            <p className="text-muted-foreground">{t("duration")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => decision.mutate({ proof, approve: false })}
            >
              {t("cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => decision.mutate({ proof, approve: true, followUps: consent.data.followUps })}
            >
              {t(consent.data.followUps ? "allowBoth" : "allow")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </Page>
  );
}

export function HubConnectionsCard() {
  const t = useT(hubMessages);
  const format = useFormatter();
  const me = useMe();
  const client = useQueryClient();
  const queryKey = ["account", "hub", me.user.id];
  const connections = useQuery({ queryKey, queryFn: () => api.get<HubConnections>("/me/hub") });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete("/me/hub/" + id),
    onSuccess: () => toast.success(t("revoked")),
    onError: (cause) => toast.error(errorMessage(cause)),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  if (connections.isPending || connections.data?.items.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("connections")}</CardTitle>
        <CardDescription>{t("active")}</CardDescription>
      </CardHeader>
      <CardContent>
        {connections.isError ? (
          <ErrorState error={connections.error} onRetry={() => void connections.refetch()} />
        ) : (
          <ul className="divide-y rounded-md border">
            {connections.data.items.map((item) => (
              <li
                key={item.id}
                className="flex flex-col items-start gap-3 px-3 py-2 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="font-medium">{item.hubOrigin}</p>
                  {item.followUps && <p className="text-sm">{t("alsoFollowUps")}</p>}
                  <p className="text-muted-foreground text-xs">
                    {t("dates", {
                      start: format.dateTime(item.createdAt),
                      end: format.dateTime(item.expiresAt),
                    })}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(item.id)}
                >
                  {t("revoke")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
