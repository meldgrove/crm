import { useModuleEnabled } from "@/lib/modules";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Download, FileUp, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import type { ImportRun } from "@crm/shared/api/imports";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Spinner } from "@meldgrove/ui/spinner";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@meldgrove/ui/table";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { importRunsQuery } from "./api";
import { ImportWizard } from "./import-wizard";
import { HubSpotImport } from "./hubspot-import";
import { importMessages } from "./messages";

const STATUS_BADGES: Record<ImportRun["status"], "default" | "secondary" | "destructive"> = {
  running: "secondary",
  completed: "default",
  failed: "destructive",
};

const LISTS = ["contacts", "organizations", "deals"] as const;

function ImportHistory() {
  const t = useT(importMessages);
  const format = useFormatter();
  const runs = useQuery(importRunsQuery);
  if (runs.isPending) return <LoadingState />;
  if (runs.isError) return <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />;
  if (runs.data.items.length === 0)
    return <p className="text-muted-foreground text-sm">{t("historyEmpty")}</p>;
  return (
    <Table>
      <TableCaption className="sr-only">{t("historyCaption")}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t("started")}</TableHead>
          <TableHead>{t("records")}</TableHead>
          <TableHead>{t("file")}</TableHead>
          <TableHead>{t("source")}</TableHead>
          <TableHead>{t("status")}</TableHead>
          <TableHead className="text-right">{t("created")}</TableHead>
          <TableHead className="text-right">{t("updated")}</TableHead>
          <TableHead className="text-right">{t("unchanged")}</TableHead>
          <TableHead className="text-right">{t("duplicates")}</TableHead>
          <TableHead className="text-right">{t("errors")}</TableHead>
          <TableHead>{t("by")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.data.items.map((run) => (
          <TableRow key={run.id}>
            <TableCell className="whitespace-nowrap">{format.dateTime(run.createdAt)}</TableCell>
            <TableCell>{t(`type_${run.type}`)}</TableCell>
            <TableCell className="max-w-48 truncate" title={run.fileName ?? undefined}>
              {run.fileName ?? "—"}
            </TableCell>
            <TableCell className="max-w-40 truncate" title={run.source ?? undefined}>
              {run.source ?? "—"}
            </TableCell>
            <TableCell>
              <Badge variant={STATUS_BADGES[run.status]}>{t(`run_${run.status}`)}</Badge>
            </TableCell>
            <TableCell className="text-right tabular-nums">{format.number(run.createdCount)}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(run.updatedCount)}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(run.unchangedCount)}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(run.skippedCount)}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(run.errorCount)}</TableCell>
            <TableCell>{run.createdBy?.label ?? "—"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function FullExport() {
  const t = useT(importMessages);
  const [pending, setPending] = useState(false);
  const run = async () => {
    setPending(true);
    const toastId = toast.loading(t("exporting"));
    try {
      // A POST, so links on other sites can't start one.
      await api.download("/exports/full", undefined, "crm-export.json");
      toast.success(t("exportDone"), { id: toastId });
    } catch (error) {
      toast.error(errorMessage(error), { id: toastId });
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <Alert>
        <ShieldAlert />
        <AlertTitle>{t("privacyTitle")}</AlertTitle>
        <AlertDescription>{t("privacyText")}</AlertDescription>
      </Alert>
      <div>
        <Button type="button" onClick={() => void run()} disabled={pending}>
          {pending ? <Spinner /> : <Download />}
          {t("downloadFull")}
        </Button>
      </div>
    </div>
  );
}

/** Admin → Import & export: the CSV import wizard, its history, and exports. */
export function ImportExportPage() {
  const superadmin = useHasRole("superadmin");
  const deals = useModuleEnabled("deals");
  const t = useT(importMessages);
  const [importing, setImporting] = useState(false);
  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("importTitle")}</h2>
          </CardTitle>
          <CardDescription>{t("importText")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div>
            <Button type="button" onClick={() => setImporting(true)}>
              <FileUp />
              {t("startImport")}
            </Button>
          </div>
          <section aria-labelledby="import-history" className="flex flex-col gap-2">
            <h3 id="import-history" className="text-sm font-medium">
              {t("historyTitle")}
            </h3>
            <ImportHistory />
          </section>
        </CardContent>
      </Card>
      {superadmin && <HubSpotImport />}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("exportTitle")}</h2>
          </CardTitle>
          <CardDescription>{t("exportText")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <FullExport />
          <section aria-labelledby="csv-exports" className="flex flex-col gap-2">
            <h3 id="csv-exports" className="text-sm font-medium">
              {t("csvTitle")}
            </h3>
            <p className="text-muted-foreground text-sm">{t("csvText")}</p>
            <ul className="flex flex-wrap gap-2">
              {LISTS.filter((list) => list !== "deals" || deals).map((list) => (
                <li key={list}>
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/${list}`}>{t(`list_${list}`)}</Link>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </CardContent>
      </Card>
      <ImportWizard open={importing} onOpenChange={setImporting} />
    </Page>
  );
}
