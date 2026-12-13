import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";
import { RECORD_PATHS, isRecordType, type RecordType } from "@crm/shared/entities";
import type { HistoryChange, HistoryEntry, HistoryValue } from "@crm/shared/api/audit";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Spinner } from "@meldgrove/ui/spinner";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useRecordHistory } from "../api";
import { historyMessages } from "../messages";
import { useActionLabel } from "./action-label";

function Value({ value }: { value: HistoryValue }) {
  const t = useT(historyMessages);
  const format = useFormatter();
  switch (value.kind) {
    case "empty":
      return <span className="text-muted-foreground italic">{t("emptyValue")}</span>;
    case "hidden":
      return <span className="text-muted-foreground italic">{t("hidden")}</span>;
    case "text":
      return <span className="break-words whitespace-pre-wrap">{value.text}</span>;
    case "number":
      return <span className="tabular-nums">{format.number(value.value)}</span>;
    case "currency":
      return <span className="tabular-nums">{format.currency(value.value, value.currency)}</span>;
    case "boolean":
      return <span>{value.value ? t("yes") : t("no")}</span>;
    case "date":
      return <span>{format.date(value.value)}</span>;
    case "datetime":
      return <span>{format.dateTime(value.value)}</span>;
    case "list":
      return (
        <span className="break-words">
          {value.items.join(", ")}
          {value.more > 0 ? (
            <span className="text-muted-foreground"> {t("more", { count: value.more })}</span>
          ) : null}
        </span>
      );
    case "ref": {
      if (value.label === null)
        return <span className="text-muted-foreground italic">{t("unavailable")}</span>;
      const label = value.label || "—";
      return isRecordType(value.entityType) ? (
        <Link
          to={`/${RECORD_PATHS[value.entityType]}/${value.id}`}
          className="underline-offset-4 hover:underline"
        >
          {label}
        </Link>
      ) : (
        <span>{label}</span>
      );
    }
  }
}

function Change({ change }: { change: HistoryChange }) {
  const t = useT(historyMessages);
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[minmax(8rem,12rem)_1fr] sm:gap-3">
      <dt className="text-muted-foreground text-sm">
        {change.label}
        {change.fieldState !== "active" ? (
          <Badge variant="outline" className="ml-1.5 align-middle">
            {change.fieldState === "archived" ? t("archivedField") : t("removedField")}
          </Badge>
        ) : null}
      </dt>
      <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
        <span className="sr-only">{t("before")}: </span>
        <span className="text-muted-foreground line-through decoration-1">
          <Value value={change.before} />
        </span>
        <span aria-hidden="true">→</span>
        <span className="sr-only">{t("after")}: </span>
        <Value value={change.after} />
      </dd>
    </div>
  );
}

function actorLabel(entry: HistoryEntry, t: (key: keyof typeof historyMessages.en) => string): string {
  if (entry.actor.label) return entry.actor.label;
  switch (entry.actor.kind) {
    case "public_form":
      return t("publicForm");
    case "public_registration":
      return t("publicRegistration");
    case "import":
      return t("import");
    case "system":
      return t("system");
    default:
      return t("unknown");
  }
}

function Entry({ entry }: { entry: HistoryEntry }) {
  const t = useT(historyMessages);
  const actionLabel = useActionLabel();
  const format = useFormatter();
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm">
          <span className="font-medium">{actionLabel(entry.action)}</span>
          <span className="text-muted-foreground"> · {actorLabel(entry, t)}</span>
        </p>
        <time dateTime={entry.createdAt} className="text-muted-foreground text-xs">
          {format.dateTime(entry.createdAt)}
        </time>
      </div>
      {entry.changes.length > 0 ? (
        <dl className="divide-y">
          {entry.changes.map((change) => (
            <Change key={change.field} change={change} />
          ))}
        </dl>
      ) : entry.action === "update" ? (
        <p className="text-muted-foreground mt-1 text-sm">{t("noFieldChanges")}</p>
      ) : null}
    </li>
  );
}

function HistoryList(props: { entityType: RecordType; entityId: string }) {
  const t = useT(historyMessages);
  const history = useRecordHistory(props.entityType, props.entityId, true);
  if (history.isPending) return <LoadingState />;
  if (history.isError) return <ErrorState error={history.error} onRetry={() => void history.refetch()} />;
  const entries = history.data.pages.flatMap((page) => page.entries);
  if (entries.length === 0) return <EmptyState icon={<History />} title={t("empty")} />;
  return (
    <>
      <ol className="divide-y">
        {entries.map((entry) => (
          <Entry key={entry.id} entry={entry} />
        ))}
      </ol>
      {history.hasNextPage ? (
        <div className="pt-3">
          <Button
            variant="outline"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? <Spinner /> : null}
            {t("loadOlder")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * The change history of a record from the audit log (superadmins only):
 * field labels, before and after values in the person's formats, and
 * "Load older entries" paging.
 */
export function RecordHistory(props: { entityType: RecordType; entityId: string }) {
  const t = useT(historyMessages);
  const superadmin = useHasRole("superadmin");
  if (!superadmin) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <HistoryList entityType={props.entityType} entityId={props.entityId} />
      </CardContent>
    </Card>
  );
}
