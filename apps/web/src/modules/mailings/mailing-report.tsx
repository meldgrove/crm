import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Ban,
  ChevronDown,
  MousePointerClick,
  MailOpen,
  Pencil,
  RotateCcw,
  Share2,
  Trash2,
  TriangleAlert,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  MAILING_RECIPIENT_STATUSES,
  type Mailing,
  type MailingRecipientStatus,
} from "@crm/shared/api/mailings";
import { levelAtLeast } from "@crm/shared/roles";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@meldgrove/ui/collapsible";
import { Progress } from "@meldgrove/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { ShareDialog } from "@/components/records/share-dialog";
import { EmailFrame } from "@/modules/emails/components/email-frame";
import { Pager, SearchBox } from "@/modules/segments/components/pager";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { errorMessage } from "@/lib/api";
import {
  useBackToDraft,
  useCancelMailing,
  useDeleteMailing,
  useMailingRecipients,
  useRetryFailed,
} from "./api";
import { MailingStatusBadge, RecipientStatusBadge } from "./components/status-badge";
import { mailingMessages } from "./messages";

export type ReportSearch = { rq?: string; rstatus?: MailingRecipientStatus; rpage?: number };

const PAGE_SIZE = 50;

function Counter(props: { label: string; value: number; hint?: string }) {
  const format = useFormatter();
  return (
    <div className="rounded-md border p-3" title={props.hint}>
      <dt className="text-muted-foreground text-xs">{props.label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{format.number(props.value)}</dd>
    </div>
  );
}

function RecipientsCard(props: {
  mailing: Mailing;
  search: ReportSearch;
  onSearch: (patch: ReportSearch) => void;
}) {
  const { mailing, search } = props;
  const t = useT(mailingMessages);
  const format = useFormatter();
  const page = search.rpage ?? 1;
  const recipients = useMailingRecipients(
    mailing.id,
    { q: search.rq, status: search.rstatus, page, pageSize: PAGE_SIZE },
    mailing.status === "sending",
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("recipientsTitle")}</CardTitle>
        <CardDescription>{t("recipientsHidden")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <SearchBox
            value={search.rq ?? ""}
            placeholder={t("searchRecipients")}
            onSearch={(rq) => props.onSearch({ rq: rq || undefined, rpage: undefined })}
          />
          <Select
            value={search.rstatus ?? "all"}
            onValueChange={(value) =>
              props.onSearch({
                rstatus: value === "all" ? undefined : (value as MailingRecipientStatus),
                rpage: undefined,
              })
            }
          >
            <SelectTrigger className="w-full sm:w-56" aria-label={t("recipientStatus")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("allRecipients")}</SelectItem>
              {MAILING_RECIPIENT_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  {t(`rstatus_${status}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {recipients.isPending ? (
          <LoadingState />
        ) : recipients.isError ? (
          <ErrorState error={recipients.error} onRetry={() => void recipients.refetch()} />
        ) : recipients.data.items.length === 0 ? (
          <EmptyState icon={<Users />} title={t("noRecipients")} />
        ) : (
          <>
            <ul className="divide-y rounded-md border">
              {recipients.data.items.map((recipient) => (
                <li
                  key={recipient.id}
                  className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:gap-3"
                >
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    {recipient.contactId ? (
                      <Link
                        to="/contacts/$id"
                        params={{ id: recipient.contactId }}
                        className="truncate font-medium underline-offset-2 hover:underline"
                      >
                        {recipient.name}
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{recipient.name}</span>
                    )}
                    <span className="text-muted-foreground truncate text-sm">{recipient.email}</span>
                    {recipient.lastError && recipient.status !== "sent" ? (
                      <span className="text-destructive text-xs break-words">{recipient.lastError}</span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center gap-2 text-sm">
                    {recipient.openedAt ? (
                      <span title={`${t("opened")}: ${format.dateTime(recipient.openedAt)}`}>
                        <MailOpen className="text-muted-foreground size-4" aria-hidden />
                        <span className="sr-only">{t("opened")}</span>
                      </span>
                    ) : null}
                    {recipient.clickedAt ? (
                      <span title={`${t("clicked")}: ${format.dateTime(recipient.clickedAt)}`}>
                        <MousePointerClick className="text-muted-foreground size-4" aria-hidden />
                        <span className="sr-only">{t("clicked")}</span>
                      </span>
                    ) : null}
                    {recipient.sentAt ? (
                      <time className="text-muted-foreground text-xs" dateTime={recipient.sentAt}>
                        {format.dateTime(recipient.sentAt)}
                      </time>
                    ) : null}
                    <RecipientStatusBadge status={recipient.status} />
                  </span>
                </li>
              ))}
            </ul>
            <Pager
              page={page}
              pageSize={PAGE_SIZE}
              total={recipients.data.total}
              onPage={(next) => props.onSearch({ rpage: next > 1 ? next : undefined })}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** A mailing that is scheduled, sending or finished: progress, counters, recipients and actions. */
export function MailingReport(props: { mailing: Mailing; search: ReportSearch }) {
  const { mailing } = props;
  const t = useT(mailingMessages);
  const tc = useT(common);
  const format = useFormatter();
  const navigate = useNavigate();
  const isManager = useHasRole("manager");
  const canWrite = levelAtLeast(mailing.access, "write");
  const cancel = useCancelMailing(mailing.id);
  const retry = useRetryFailed(mailing.id);
  const reopen = useBackToDraft(mailing.id);
  const remove = useDeleteMailing();
  const [dialog, setDialog] = useState<"cancel" | "delete" | "share" | null>(null);
  const { counts } = mailing;
  const done = counts.recipients - counts.pending - counts.sending;
  const onSearch = (patch: ReportSearch) =>
    void navigate({
      to: "/mailings/$id",
      params: { id: mailing.id },
      search: (previous: ReportSearch) => ({ ...previous, ...patch }),
      replace: true,
    });

  const runRetry = async () => {
    try {
      const result = await retry.mutateAsync();
      if (result.requeued > 0) toast.success(t("retried", { count: result.requeued }));
      else toast.info(t("retryNone"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const runReopen = async () => {
    try {
      await reopen.mutateAsync();
      toast.success(t("unscheduled"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const counters: { key: string; label: string; value: number; show: boolean; hint?: string }[] = [
    { key: "recipients", label: t("counter_recipients"), value: counts.recipients, show: true },
    { key: "sent", label: t("counter_sent"), value: counts.sent + counts.bounced, show: true },
    {
      key: "pending",
      label: t("counter_pending"),
      value: counts.pending + counts.sending,
      show: mailing.status === "sending",
    },
    { key: "failed", label: t("counter_failed"), value: counts.failed, show: true },
    { key: "suppressed", label: t("counter_suppressed"), value: counts.suppressed, show: true },
    { key: "bounced", label: t("counter_bounced"), value: counts.bounced, show: true },
    { key: "opened", label: t("counter_opened"), value: counts.opened, show: mailing.trackOpens },
    { key: "clicked", label: t("counter_clicked"), value: counts.clicked, show: mailing.trackClicks },
    {
      key: "unknown",
      label: t("counter_unknown"),
      value: counts.unknown,
      show: counts.unknown > 0,
      hint: t("unknownHint"),
    },
    { key: "cancelled", label: t("counter_cancelled"), value: counts.cancelled, show: counts.cancelled > 0 },
  ];

  return (
    <Page>
      <PageHeader
        title={mailing.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <MailingStatusBadge status={mailing.status} />
            <span className="break-words">{mailing.subject}</span>
          </span>
        }
        actions={
          <>
            {isManager &&
            canWrite &&
            counts.failed > 0 &&
            ["sending", "sent", "failed"].includes(mailing.status) ? (
              <Button variant="outline" size="sm" disabled={retry.isPending} onClick={() => void runRetry()}>
                <RotateCcw />
                {t("retryFailed")}
              </Button>
            ) : null}
            {isManager && canWrite && mailing.status === "failed" && !mailing.startedAt ? (
              <Button
                variant="outline"
                size="sm"
                disabled={reopen.isPending}
                onClick={() => void runReopen()}
              >
                <Pencil />
                {t("backToDraft")}
              </Button>
            ) : null}
            {isManager && canWrite && (mailing.status === "sending" || mailing.status === "scheduled") ? (
              <Button variant="outline" size="sm" onClick={() => setDialog("cancel")}>
                <Ban />
                {mailing.status === "scheduled" ? t("cancelSchedule") : t("cancel")}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => setDialog("share")}>
              <Share2 />
              {tc("share")}
            </Button>
            {mailing.access === "manage" && mailing.status !== "sending" && mailing.status !== "scheduled" ? (
              <Button
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() => setDialog("delete")}
              >
                <Trash2 />
                {tc("delete")}
              </Button>
            ) : null}
          </>
        }
      />

      {mailing.status === "failed" && mailing.lastError ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{t("failedTitle")}</AlertTitle>
          <AlertDescription>{mailing.lastError}</AlertDescription>
        </Alert>
      ) : null}

      {mailing.status === "scheduled" && mailing.lastError ? (
        <Alert>
          <TriangleAlert />
          <AlertTitle>{t("waitingTitle")}</AlertTitle>
          <AlertDescription>{mailing.lastError}</AlertDescription>
        </Alert>
      ) : null}

      {mailing.status === "scheduled" && mailing.scheduledAt ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("scheduledCard")}</CardTitle>
            <CardDescription>
              {t("scheduledText", {
                time: format.dateTime(mailing.scheduledAt),
                name: mailing.sentBy?.label ?? "—",
              })}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      {mailing.status !== "scheduled" ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("progress")}</CardTitle>
            <CardDescription aria-live="polite">
              {t("progressText", { done: format.number(done), total: format.number(counts.recipients) })}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {mailing.status === "sending" ? (
              <Progress
                value={counts.recipients ? (done / counts.recipients) * 100 : 0}
                aria-label={t("progress")}
              />
            ) : null}
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {counters
                .filter((counter) => counter.show)
                .map((counter) => (
                  <Counter
                    key={counter.key}
                    label={counter.label}
                    value={counter.value}
                    hint={counter.hint}
                  />
                ))}
            </dl>
            {counts.unknown > 0 ? <p className="text-muted-foreground text-sm">{t("unknownHint")}</p> : null}
            <dl className="text-muted-foreground grid gap-1 text-sm sm:grid-cols-3">
              {mailing.sentBy ? (
                <div>
                  <dt className="inline">{t("sentBy")}: </dt>
                  <dd className="inline">{mailing.sentBy.label}</dd>
                </div>
              ) : null}
              {mailing.startedAt ? (
                <div>
                  <dt className="inline">{t("startedAt")}: </dt>
                  <dd className="inline">{format.dateTime(mailing.startedAt)}</dd>
                </div>
              ) : null}
              {mailing.completedAt ? (
                <div>
                  <dt className="inline">{t("completedAt")}: </dt>
                  <dd className="inline">{format.dateTime(mailing.completedAt)}</dd>
                </div>
              ) : null}
            </dl>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <Collapsible>
          <CardHeader>
            <CardTitle>{t("message")}</CardTitle>
            <CardDescription>
              {t("sender")}: {mailing.account?.label ?? t("defaultAccount")} · {t("audience")}:{" "}
              {mailing.audience ? t(`kind_${mailing.audience.kind}`) : "—"}
              {mailing.audienceLabel ? ` (${mailing.audienceLabel})` : ""}
            </CardDescription>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="w-fit">
                <ChevronDown />
                {t("showMessage")}
              </Button>
            </CollapsibleTrigger>
          </CardHeader>
          <CollapsibleContent>
            <CardContent>
              <EmailFrame html={mailing.bodyHtml} title={t("emailFrame")} className="rounded-md border" />
            </CardContent>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      {mailing.status !== "scheduled" ? (
        <RecipientsCard mailing={mailing} search={props.search} onSearch={onSearch} />
      ) : null}

      <ConfirmDialog
        open={dialog === "cancel"}
        onOpenChange={(open) => setDialog(open ? "cancel" : null)}
        title={
          mailing.status === "scheduled"
            ? t("cancelScheduleTitle", { name: mailing.name })
            : t("cancelTitle", { name: mailing.name })
        }
        description={mailing.status === "scheduled" ? t("cancelScheduleText") : t("cancelText")}
        confirmLabel={mailing.status === "scheduled" ? t("cancelSchedule") : t("cancel")}
        destructive={mailing.status === "sending"}
        onConfirm={async () => {
          try {
            const result = await cancel.mutateAsync();
            toast.success(result.status === "draft" ? t("unscheduled") : t("cancelled"));
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        title={t("deleteTitle", { name: mailing.name })}
        description={t("deleteText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          try {
            await remove.mutateAsync(mailing.id);
            toast.success(t("deleted"));
            void navigate({ to: "/mailings" });
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
      <ShareDialog
        entityType="mailing"
        ids={[mailing.id]}
        name={mailing.name}
        open={dialog === "share"}
        onOpenChange={(open) => setDialog(open ? "share" : null)}
      />
    </Page>
  );
}
