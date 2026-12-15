import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Send } from "lucide-react";
import { WEBHOOK_DELIVERY_STATUSES, type WebhookDeliveryStatus } from "@crm/shared/api/webhooks";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { loadFailed } from "@/lib/records";
import { useDeliveries, useWebhook } from "./api";
import { messages } from "./messages";
import { webhookDetailRoute } from "./routes";
import {
  DeliveryStatusBadge,
  DELIVERY_STATUS_LABELS,
  TopicLabel,
  WebhookStatusBadge,
} from "./components/labels";
import { useTestAction, WebhookActions } from "./components/webhook-actions";
import { DeliverySheet } from "./components/delivery-sheet";

const ALL = "all";

function Deliveries({ webhookId }: { webhookId: string }) {
  const t = useT(messages);
  const format = useFormatter();
  const search = webhookDetailRoute.useSearch();
  const navigate = webhookDetailRoute.useNavigate();
  const page = search.page ?? 1;
  const deliveries = useDeliveries(webhookId, { page, status: search.status });
  const pages = deliveries.data
    ? Math.max(1, Math.ceil(deliveries.data.total / deliveries.data.pageSize))
    : 1;
  const setSearch = (next: Partial<typeof search>) =>
    void navigate({ search: (previous: typeof search) => ({ ...previous, ...next }), replace: true });

  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle>
          <h2>{t("deliveries")}</h2>
        </CardTitle>
        <Select
          value={search.status ?? ALL}
          onValueChange={(value) =>
            setSearch({
              status: value === ALL ? undefined : (value as WebhookDeliveryStatus),
              page: undefined,
            })
          }
        >
          <SelectTrigger className="w-44" aria-label={t("filterStatus")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allStatuses")}</SelectItem>
            {WEBHOOK_DELIVERY_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {t(DELIVERY_STATUS_LABELS[status])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="grid gap-4">
        {deliveries.isPending ? (
          <LoadingState />
        ) : deliveries.isError ? (
          <ErrorState error={deliveries.error} onRetry={() => void deliveries.refetch()} />
        ) : deliveries.data.items.length === 0 ? (
          <p className="text-muted-foreground py-6 text-center text-sm">
            {search.status ? t("deliveriesEmpty") : t("noDeliveries")}
          </p>
        ) : (
          <>
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("time")}</TableHead>
                    <TableHead>{t("status")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t("topic")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("attempts")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("response")}</TableHead>
                    <TableHead className="hidden lg:table-cell">{t("error")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {deliveries.data.items.map((delivery) => (
                    <TableRow
                      key={delivery.id}
                      data-state={search.delivery === delivery.id ? "selected" : undefined}
                    >
                      <TableCell>
                        <Link
                          to="/admin/webhooks/$id"
                          params={{ id: webhookId }}
                          search={{ ...search, delivery: delivery.id }}
                          className="underline-offset-4 hover:underline"
                          aria-label={t("openDelivery", { time: format.dateTime(delivery.createdAt) })}
                        >
                          <time dateTime={delivery.createdAt}>{format.dateTime(delivery.createdAt)}</time>
                        </Link>
                      </TableCell>
                      <TableCell>
                        <DeliveryStatusBadge status={delivery.status} />
                      </TableCell>
                      <TableCell className="hidden whitespace-normal sm:table-cell">
                        <TopicLabel topic={delivery.topic} withCode={false} />
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {format.number(delivery.attempts)}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {delivery.responseStatus ?? <span className="text-muted-foreground">–</span>}
                      </TableCell>
                      <TableCell className="text-muted-foreground hidden max-w-72 truncate lg:table-cell">
                        <span title={delivery.lastError ?? undefined}>{delivery.lastError ?? ""}</span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {pages > 1 ? (
              <nav className="flex items-center justify-between gap-2" aria-label={t("deliveries")}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setSearch({ page: page - 1 > 1 ? page - 1 : undefined })}
                >
                  <ChevronLeft />
                  {t("previous")}
                </Button>
                <span className="text-muted-foreground text-sm">{t("pageOf", { page, pages })}</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pages}
                  onClick={() => setSearch({ page: page + 1 })}
                >
                  {t("next")}
                  <ChevronRight />
                </Button>
              </nav>
            ) : null}
          </>
        )}
      </CardContent>
      <DeliverySheet deliveryId={search.delivery} onClose={() => setSearch({ delivery: undefined })} />
    </Card>
  );
}

/** /admin/webhooks/$id: a webhook, its settings and its delivery log. */
export function WebhookDetailPage() {
  const t = useT(messages);
  const format = useFormatter();
  const { id } = webhookDetailRoute.useParams();
  const navigate = webhookDetailRoute.useNavigate();
  const webhook = useWebhook(id);
  const test = useTestAction();

  if (webhook.isPending) return <LoadingState />;
  if (loadFailed(webhook)) {
    return (
      <Page>
        <ErrorState error={webhook.error} onRetry={() => void webhook.refetch()} />
      </Page>
    );
  }
  const data = webhook.data;

  return (
    <Page>
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to="/admin/webhooks">
            <ChevronLeft />
            {t("back")}
          </Link>
        </Button>
      </div>
      <PageHeader
        title={data.name}
        description={<span className="font-mono text-xs break-all">{data.urlHint}</span>}
        actions={
          <>
            <Button variant="outline" onClick={() => void test.run(data)} disabled={test.pending}>
              {test.pending ? <Spinner /> : <Send />}
              {t("sendTest")}
            </Button>
            <WebhookActions webhook={data} onDeleted={() => void navigate({ to: "/admin/webhooks" })} />
          </>
        }
      />
      {data.urlHint === null ? (
        <Alert variant="destructive">
          <AlertDescription>{t("urlUnreadable")}</AlertDescription>
        </Alert>
      ) : null}
      {data.status === "disabled" && data.disabledAt ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("disabledText", { date: format.dateTime(data.disabledAt), count: data.consecutiveFailures })}
          </AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-1">
              <dt className="text-muted-foreground text-xs">{t("status")}</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <WebhookStatusBadge status={data.status} />
                {data.consecutiveFailures > 0 ? (
                  <span className="text-destructive text-xs">
                    {t("failures", { count: data.consecutiveFailures })}
                  </span>
                ) : null}
              </dd>
            </div>
            <div className="grid gap-1 sm:col-span-2">
              <dt className="text-muted-foreground text-xs">{t("topics")}</dt>
              <dd className="flex flex-wrap gap-1.5">
                {data.topics.map((topic) => (
                  <Badge key={topic} variant="outline" className="font-mono">
                    {topic === "*" ? t("allTopics") : topic}
                  </Badge>
                ))}
              </dd>
            </div>
            <div className="grid gap-1">
              <dt className="text-muted-foreground text-xs">{t("createdAt")}</dt>
              <dd className="text-sm">
                {format.date(data.createdAt)}
                {data.createdBy ? ` · ${data.createdBy.name}` : ""}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      <Deliveries webhookId={data.id} />
    </Page>
  );
}
