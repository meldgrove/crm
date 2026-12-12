import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import {
  REPEAT_PROBLEMS,
  type ImportField,
  type ImportRowResult,
  type ImportRowStatus,
  type ImportType,
} from "@crm/shared/api/imports";
import { RECORD_PATHS } from "@crm/shared/entities";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Label } from "@meldgrove/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@meldgrove/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { wizardMessages } from "./messages";

export const PAGE_SIZE = 100;

export type ResultFilter = "all" | "error" | "duplicate" | "valid" | "update" | "unchanged";

type Translate = (
  key: keyof typeof wizardMessages.en & string,
  params?: Record<string, string | number>,
) => string;

const problemKeys = new Map(
  (Object.keys(REPEAT_PROBLEMS) as (keyof typeof REPEAT_PROBLEMS)[]).map((key) => [
    REPEAT_PROBLEMS[key],
    key,
  ]),
);

/** The messages of a row result, in the person's language (field labels from the field list). */
export function rowMessages(result: ImportRowResult, t: Translate, fields: readonly ImportField[]): string[] {
  if (result.status === "duplicate") {
    const value = result.value;
    if (result.duplicateOfRow !== null) {
      return [
        t(result.rule === "email" ? "dup_email_row" : "dup_name_row", { row: result.duplicateOfRow, value }),
      ];
    }
    return [t(result.rule === "email" ? "dup_email_existing" : "dup_name_existing", { value })];
  }
  if (result.status !== "error") return [];
  const translate = (message: string) => {
    const key = problemKeys.get(message);
    return key ? t(key) : message;
  };
  const labels = new Map(fields.map((field) => [field.id, field.label]));
  const messages = Object.entries(result.fields).flatMap(([field, list]) =>
    list.map((message) =>
      labels.has(field) ? `${labels.get(field)}: ${translate(message)}` : translate(message),
    ),
  );
  return messages.length > 0 ? messages : [translate(result.message)];
}

const BADGES: Record<ImportRowStatus, "default" | "secondary" | "destructive" | "outline"> = {
  valid: "secondary",
  created: "default",
  update: "secondary",
  updated: "default",
  unchanged: "outline",
  duplicate: "outline",
  error: "destructive",
};

function matches(result: ImportRowResult, filter: ResultFilter): boolean {
  if (filter === "all") return true;
  if (filter === "update") return result.status === "update" || result.status === "updated";
  if (filter === "valid") return result.status === "valid" || result.status === "created";
  return result.status === filter;
}

/** Row results with a filter and pages of 100 rows. */
export function ReviewTable(props: {
  type: ImportType;
  results: readonly ImportRowResult[];
  recordIds?: string[];
  fields: readonly ImportField[];
}) {
  const t = useT(wizardMessages);
  const tc = useT(common);
  const format = useFormatter();
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [page, setPage] = useState(1);
  const filtered = useMemo(
    () => props.results.filter((result) => matches(result, filter)),
    [props.results, filter],
  );
  const filters: ResultFilter[] = props.recordIds
    ? ["all", "error", "valid", "update", "unchanged"]
    : ["all", "error", "duplicate", "valid"];
  const display = (field: ImportField | undefined, value: unknown): string => {
    if (value == null || value === "") return "—";
    if (Array.isArray(value)) return value.map((item) => display(field, item)).join(", ") || "—";
    if (typeof value === "number") return format.number(value);
    if (typeof value === "boolean") return tc(value ? "yes" : "no");
    if (field?.format === "date") return format.date(String(value));
    if (field?.format === "datetime") return format.dateTime(String(value));
    return field?.options?.find((option) => option.value === value)?.label ?? String(value);
  };
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="import-filter">{t("show")}</Label>
        <Select
          value={filter}
          onValueChange={(value) => {
            setFilter(value as ResultFilter);
            setPage(1);
          }}
        >
          <SelectTrigger id="import-filter" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {filters.map((value) => (
              <SelectItem key={value} value={value}>
                {value === "valid" && props.recordIds ? t("filter_new") : t(`filter_${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="max-h-[45vh] overflow-y-auto rounded-md border">
        <Table>
          <TableCaption className="sr-only">{t("resultsCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 sm:w-16">{t("row")}</TableHead>
              <TableHead className="w-20 sm:w-28">{t("result")}</TableHead>
              <TableHead>{t("details")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="text-muted-foreground text-center">
                  {t("noRows")}
                </TableCell>
              </TableRow>
            ) : (
              shown.map((result) => (
                <TableRow key={result.row}>
                  <TableCell className="tabular-nums">{format.number(result.row)}</TableCell>
                  <TableCell>
                    <Badge variant={BADGES[result.status]}>
                      {result.status === "valid" && props.recordIds
                        ? t("status_new")
                        : t(`status_${result.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    {props.recordIds ? (
                      <p className="font-medium">{props.recordIds[result.row - 1]}</p>
                    ) : null}
                    {result.status === "update" ? (
                      <ul>
                        {Object.entries(result.changes).map(([id, [before, after]]) => {
                          const field = props.fields.find((item) => item.id === id);
                          return (
                            <li key={id}>
                              {field?.label ?? id} · {display(field, before)} → {display(field, after)}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    <ul className="flex flex-col gap-0.5">
                      {rowMessages(result, t, props.fields).map((message, index) => (
                        <li key={index}>{message}</li>
                      ))}
                    </ul>
                    {(result.status === "duplicate" && result.existingId) ||
                    result.status === "update" ||
                    result.status === "unchanged" ? (
                      <Link
                        to={`/${RECORD_PATHS[props.type]}/${result.status === "duplicate" ? result.existingId : result.id}`}
                        target="_blank"
                        className="text-primary inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline"
                      >
                        {t("openExisting")}
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </Link>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={current <= 1}
          onClick={() => setPage(current - 1)}
        >
          {t("previousPage")}
        </Button>
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {tc("page", { page: format.number(current), pages: format.number(pages) })} ·{" "}
          {tc("rows", { count: format.number(filtered.length) })}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={current >= pages}
          onClick={() => setPage(current + 1)}
        >
          {t("nextPage")}
        </Button>
      </div>
    </div>
  );
}
