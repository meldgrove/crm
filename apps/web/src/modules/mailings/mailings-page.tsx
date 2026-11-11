import { Link, useNavigate } from "@tanstack/react-router";
import { MailPlus, Plus } from "lucide-react";
import { MAILING_STATUSES, type MailingStatus, type MailingSummary } from "@crm/shared/api/mailings";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Pager, SearchBox } from "@/modules/segments/components/pager";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useMailings } from "./api";
import { MailingStatusBadge } from "./components/status-badge";
import { mailingMessages } from "./messages";

export type MailingsSearch = { q?: string; status?: MailingStatus; page?: number };

const PAGE_SIZE = 50;

function MailingRow({ mailing }: { mailing: MailingSummary }) {
  const t = useT(mailingMessages);
  const format = useFormatter();
  const { counts } = mailing;
  const done = counts.recipients - counts.pending - counts.sending;
  const when =
    mailing.status === "scheduled" && mailing.scheduledAt
      ? t("scheduledFor", { time: format.dateTime(mailing.scheduledAt) })
      : mailing.startedAt
        ? t("sentOn", { time: format.date(mailing.startedAt) })
        : t("createdOn", { time: format.date(mailing.createdAt) });
  return (
    <li>
      <Link
        to="/mailings/$id"
        params={{ id: mailing.id }}
        className="hover:bg-muted/50 focus-visible:ring-ring/50 flex flex-col gap-2 px-4 py-3 outline-none focus-visible:ring-[3px] sm:flex-row sm:items-center sm:gap-4"
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate font-medium">{mailing.name}</span>
            <MailingStatusBadge status={mailing.status} />
          </span>
          <span className="text-muted-foreground truncate text-sm">{mailing.subject || t("noSubject")}</span>
          <span className="text-muted-foreground text-xs">
            {mailing.audience ? t(`kind_${mailing.audience.kind}`) : null}
            {mailing.audienceLabel ? `: ${mailing.audienceLabel}` : null}
            {mailing.audience ? " · " : null}
            {when}
          </span>
        </span>
        {mailing.status !== "draft" && mailing.status !== "scheduled" ? (
          <span className="flex w-full shrink-0 flex-col gap-1 sm:w-48">
            <span className="text-muted-foreground text-sm">
              {t("sentOf", {
                sent: format.number(counts.sent + counts.bounced),
                total: format.number(counts.recipients),
              })}
            </span>
            {mailing.status === "sending" ? (
              <Progress
                value={counts.recipients ? (done / counts.recipients) * 100 : 0}
                aria-label={t("progressText", {
                  done: format.number(done),
                  total: format.number(counts.recipients),
                })}
              />
            ) : null}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** /mailings: drafts, scheduled and sent mailings, newest first, with progress. */
export function MailingsPage({ search }: { search: MailingsSearch }) {
  const t = useT(mailingMessages);
  const navigate = useNavigate({ from: "/mailings" });
  const canCreate = useHasRole("member");
  const page = search.page ?? 1;
  const mailings = useMailings({ q: search.q, status: search.status, page, pageSize: PAGE_SIZE });
  const update = (patch: Partial<MailingsSearch>) =>
    void navigate({
      search: (previous: MailingsSearch) => ({ ...previous, page: undefined, ...patch }),
      replace: true,
    });
  const filtered = Boolean(search.q || search.status);
  const newButton = canCreate ? (
    <Button asChild>
      <Link to="/mailings/new">
        <Plus />
        {t("newMailing")}
      </Link>
    </Button>
  ) : null;

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} actions={newButton} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchBox
          value={search.q ?? ""}
          placeholder={t("searchPlaceholder")}
          onSearch={(q) => update({ q: q || undefined })}
        />
        <Select
          value={search.status ?? "all"}
          onValueChange={(value) =>
            update({ status: value === "all" ? undefined : (value as MailingStatus) })
          }
        >
          <SelectTrigger className="w-full sm:w-44" aria-label={t("statusFilter")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("allStatuses")}</SelectItem>
            {MAILING_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {t(`status_${status}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {mailings.isPending ? (
        <LoadingState />
      ) : mailings.isError ? (
        <ErrorState error={mailings.error} onRetry={() => void mailings.refetch()} />
      ) : mailings.data.items.length === 0 ? (
        <EmptyState
          icon={<MailPlus />}
          title={filtered ? t("noMatches") : t("emptyTitle")}
          description={filtered ? undefined : t("emptyText")}
          action={filtered ? undefined : newButton}
        />
      ) : (
        <>
          <ul className="divide-y rounded-md border">
            {mailings.data.items.map((mailing) => (
              <MailingRow key={mailing.id} mailing={mailing} />
            ))}
          </ul>
          <Pager
            page={page}
            pageSize={PAGE_SIZE}
            total={mailings.data.total}
            onPage={(next) =>
              void navigate({
                search: (previous: MailingsSearch) => ({ ...previous, page: next > 1 ? next : undefined }),
              })
            }
          />
        </>
      )}
    </Page>
  );
}
