import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { BookOpen, Plus, Webhook as WebhookIcon } from "lucide-react";
import type { Webhook, WebhookWithSecret } from "@crm/shared/api/webhooks";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Button } from "@meldgrove/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useWebhooks } from "./api";
import { messages } from "./messages";
import { DeliveryStatusBadge, TopicsSummary, WebhookStatusBadge } from "./components/labels";
import { WebhookActions } from "./components/webhook-actions";
import { SecretDialog, WebhookDialog } from "./components/webhook-dialog";

function WebhookRow({ webhook }: { webhook: Webhook }) {
  const t = useT(messages);
  const format = useFormatter();
  return (
    <TableRow>
      <TableCell className="max-w-80 align-top whitespace-normal">
        <Link
          to="/admin/webhooks/$id"
          params={{ id: webhook.id }}
          className="font-medium underline-offset-4 hover:underline"
        >
          {webhook.name}
        </Link>
        {webhook.urlHint === null ? (
          <div className="text-destructive text-xs">{t("urlUnreadable")}</div>
        ) : (
          <div className="text-muted-foreground font-mono text-xs break-all">{webhook.urlHint}</div>
        )}
      </TableCell>
      <TableCell className="align-top whitespace-normal">
        <div className="flex flex-col items-start gap-1">
          <WebhookStatusBadge status={webhook.status} />
          {webhook.consecutiveFailures > 0 ? (
            <span className="text-destructive text-xs">
              {t("failures", { count: webhook.consecutiveFailures })}
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="hidden align-top whitespace-normal md:table-cell">
        <TopicsSummary topics={webhook.topics} />
      </TableCell>
      <TableCell className="hidden align-top sm:table-cell">
        {webhook.lastDelivery ? (
          <div className="flex flex-col items-start gap-1">
            <DeliveryStatusBadge status={webhook.lastDelivery.status} />
            <time
              className="text-muted-foreground text-xs"
              dateTime={webhook.lastDelivery.createdAt}
              title={format.dateTime(webhook.lastDelivery.createdAt)}
            >
              {format.relative(webhook.lastDelivery.createdAt)}
            </time>
          </div>
        ) : (
          <span className="text-muted-foreground text-sm">{t("noDeliveries")}</span>
        )}
      </TableCell>
      <TableCell className="text-right align-top">
        <WebhookActions webhook={webhook} showDeliveries />
      </TableCell>
    </TableRow>
  );
}

/** /admin/webhooks: the automation webhooks. */
export function WebhooksPage() {
  const t = useT(messages);
  const tc = useT(common);
  const webhooks = useWebhooks();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<WebhookWithSecret | null>(null);

  const createButton = (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      {t("create")}
    </Button>
  );

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/admin/api">
                <BookOpen />
                {t("developerDocs")}
              </Link>
            </Button>
            {createButton}
          </>
        }
      />
      {webhooks.isPending ? (
        <LoadingState />
      ) : webhooks.isError ? (
        <ErrorState error={webhooks.error} onRetry={() => void webhooks.refetch()} />
      ) : webhooks.data.items.length === 0 ? (
        <EmptyState
          icon={<WebhookIcon />}
          title={t("emptyTitle")}
          description={t("emptyText")}
          action={createButton}
        />
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead className="hidden md:table-cell">{t("topics")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("lastDelivery")}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {webhooks.data.items.map((webhook) => (
                <WebhookRow key={webhook.id} webhook={webhook} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <WebhookDialog open={creating} onOpenChange={setCreating} onCreated={setSecret} />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </Page>
  );
}
