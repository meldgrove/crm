import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Download, FileUp } from "lucide-react";
import { toast } from "sonner";
import {
  IMPORT_TYPES,
  type ImportFields,
  type ImportRow,
  type ImportRowResult,
  type ImportType,
} from "@crm/shared/api/imports";
import { RECORD_PATHS } from "@crm/shared/entities";
import { ErrorState, LoadingState } from "@/components/states";
import { localizeImportFields } from "@/components/records/field-labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { useFormatter } from "@/hooks/use-me";
import { useLocale, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { errorMessage } from "@/lib/api";
import {
  commitBatch,
  finishRun,
  importFieldsQuery,
  importKeys,
  reviewBatch,
  saveFile,
  startRun,
} from "./api";
import { nextBatch, RowTooLargeError, toImportRow } from "./batches";
import { CsvError, readCsvFile, type CsvFile } from "./csv";
import { errorCsv } from "./error-csv";
import { autoMap, type ColumnMapping } from "./mapping";
import { MappingStep, useMappingProblems } from "./mapping-step";
import { importMessages, wizardMessages } from "./messages";
import { ReviewTable, rowMessages } from "./review-table";

type Step = "upload" | "map" | "review" | "import";
const STEPS: Step[] = ["upload", "map", "review", "import"];

/** Rows per commit request: smaller than review batches, for steady progress. */
const COMMIT_ROWS = 100;

type Progress = { done: number; total: number };
type Totals = { created: number; duplicates: number; errors: number };

function count(results: Iterable<ImportRowResult>) {
  const totals = { valid: 0, created: 0, duplicate: 0, error: 0 };
  for (const result of results) totals[result.status]++;
  return totals;
}

/**
 * The import wizard: choose the record type and a CSV file, map columns to
 * fields, review every row (batches of up to 500; nothing is saved), then
 * import the valid rows in batches. A failed batch can be retried while the
 * dialog stays open; closing it ends the import.
 */
export function ImportWizard(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(wizardMessages);
  const ti = useT(importMessages);
  const tc = useT(common);
  const format = useFormatter();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<Step>("upload");
  const [type, setType] = useState<ImportType>("contact");
  const [file, setFile] = useState<CsvFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [results, setResults] = useState<Map<number, ImportRowResult>>(new Map());
  const [progress, setProgress] = useState<Progress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [pending, setPending] = useState<ImportRow[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [finished, setFinished] = useState(false);
  // Set while the dialog is closed or gone, so a running loop stops sending.
  const closed = useRef(!props.open);
  useEffect(() => {
    closed.current = !props.open;
  }, [props.open]);
  useEffect(
    () => () => {
      closed.current = true;
    },
    [],
  );

  const locale = useLocale();
  const localize = useCallback((data: ImportFields) => localizeImportFields(data, locale), [locale]);
  const fields = useQuery({ ...importFieldsQuery(type), enabled: props.open, select: localize });
  const problems = useMappingProblems(mapping, fields.data);
  const ordered = [...results.values()].sort((a, b) => a.row - b.row);
  const counts = count(results.values());

  const reset = () => {
    setStep("upload");
    setFile(null);
    setFileError(null);
    setMapping({});
    setResults(new Map());
    setProgress(null);
    setBusy(false);
    setError(null);
    setRunId(null);
    setPending([]);
    setTotals(null);
    setFinished(false);
  };

  const close = () => {
    closed.current = true;
    if (runId && !finished) {
      // Best effort: the history shows the import as stopped.
      void finishRun(runId, { status: "failed" }).finally(() =>
        queryClient.invalidateQueries({ queryKey: importKeys.runs }),
      );
    }
    reset();
    props.onOpenChange(false);
  };

  const onOpenChange = (open: boolean) => {
    if (open) props.onOpenChange(true);
    else if (!busy) close();
  };

  const csvMessage = (problem: CsvError["problem"]) => {
    switch (problem.code) {
      case "too_many_rows":
      case "too_many_columns":
        return t(`csv_${problem.code}`, { count: format.number(problem.count) });
      case "blank_header":
        return t("csv_blank_header", { column: problem.column });
      case "duplicate_header":
        return t("csv_duplicate_header", { header: problem.header });
      case "too_many_cells":
      case "quotes":
        return t(`csv_${problem.code}`, { row: format.number(problem.row) });
      default:
        return t(`csv_${problem.code}`);
    }
  };

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    setFile(null);
    setFileError(null);
    if (!chosen) return;
    setBusy(true);
    try {
      setFile(await readCsvFile(chosen));
    } catch (failure) {
      setFileError(failure instanceof CsvError ? csvMessage(failure.problem) : errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const toMapping = (data: ImportFields) => {
    if (!file) return;
    // Column names may use the English or the translated field names.
    const english = queryClient.getQueryData<ImportFields>(importKeys.fields(type))?.fields ?? [];
    setMapping(autoMap(file.headers, [...data.fields, ...english]));
    setResults(new Map());
    setError(null);
    setStep("map");
  };

  const failureText = (failure: unknown) =>
    failure instanceof RowTooLargeError
      ? t("rowTooLarge", { row: format.number(failure.row) })
      : errorMessage(failure);

  const review = async () => {
    if (!file) return;
    const rows = file.rows.map((cells, index) => toImportRow(file.headers, cells, index + 1, mapping));
    const collected = new Map<number, ImportRowResult>();
    const seen: Record<string, number> = {};
    setBusy(true);
    setError(null);
    setProgress({ done: 0, total: rows.length });
    try {
      for (let start = 0; start < rows.length;) {
        if (closed.current) return;
        const batch = nextBatch(rows, start, (part) => ({ mapping, rows: part, seen }));
        const response = await reviewBatch(type, { mapping, rows: batch, seen });
        for (const result of response.results) {
          collected.set(result.row, result);
          if (result.status === "valid") for (const key of result.keys) seen[key] = result.row;
        }
        start += batch.length;
        setProgress({ done: start, total: rows.length });
      }
      setResults(collected);
      setPending(rows.filter((row) => collected.get(row.row)?.status === "valid"));
      setStep("review");
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const runImport = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setStep("import");
    let id = runId;
    let remaining = pending;
    const next = new Map(results);
    const sum: Totals = totals ?? { created: 0, duplicates: 0, errors: 0 };
    const total = remaining.length + sum.created + sum.duplicates + sum.errors;
    setProgress({ done: total - remaining.length, total });
    try {
      if (!id) {
        const run = await startRun({
          type,
          fileName: file.name,
          totalRows: file.rows.length,
          errorRows: count(results.values()).error,
        });
        id = run.id;
        setRunId(id);
      }
      while (remaining.length > 0) {
        if (closed.current) return;
        const runIdNow = id;
        const batch = nextBatch(
          remaining,
          0,
          (part) => ({ runId: runIdNow, mapping, rows: part }),
          COMMIT_ROWS,
        );
        const response = await commitBatch(type, { runId: runIdNow, mapping, rows: batch });
        for (const result of response.results) next.set(result.row, result);
        sum.created += response.created;
        sum.duplicates += response.duplicates;
        sum.errors += response.errors;
        remaining = remaining.slice(batch.length);
        setPending(remaining);
        setResults(new Map(next));
        setTotals({ ...sum });
        setProgress({ done: total - remaining.length, total });
      }
      await finishRun(id, { status: "completed" });
      setFinished(true);
      toast.success(t("doneToast", { count: format.number(sum.created) }));
      void queryClient.invalidateQueries({ queryKey: [RECORD_PATHS[type]] });
    } catch (failure) {
      const row = remaining[0]?.row ?? 0;
      setError(t("importStopped", { message: failureText(failure), row: format.number(row) }));
    } finally {
      setBusy(false);
      setProgress(null);
      void queryClient.invalidateQueries({ queryKey: importKeys.runs });
    }
  };

  const downloadErrors = () => {
    if (!file || !fields.data) return;
    const data = fields.data;
    const csv = errorCsv({
      headers: file.headers,
      rows: file.rows,
      results: ordered,
      messagesOf: (result) => rowMessages(result, t, data.fields),
      labels: { row: t("row"), errors: t("errorsColumn") },
    });
    const base = file.name.replace(/\.csv$/i, "");
    saveFile(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${base}-errors.csv`);
  };

  const stepIndex = STEPS.indexOf(step) + 1;
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("step", { step: stepIndex, name: t(`step_${step}`) })}</DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {step === "upload" ? (
          <div className="flex flex-col gap-5">
            <p className="text-muted-foreground text-sm">{t("uploadText")}</p>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">{t("recordType")}</legend>
              <RadioGroup
                value={type}
                onValueChange={(value) => setType(value as ImportType)}
                className="flex flex-wrap gap-4"
                disabled={busy}
              >
                {IMPORT_TYPES.map((value) => (
                  <div key={value} className="flex items-center gap-2">
                    <RadioGroupItem id={`import-type-${value}`} value={value} />
                    <Label htmlFor={`import-type-${value}`} className="font-normal">
                      {ti(`type_${value}`)}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            </fieldset>
            <div className="flex flex-col gap-2">
              <Label htmlFor="import-file">{t("file")}</Label>
              <Input
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                onChange={(event) => void chooseFile(event)}
                disabled={busy}
                aria-describedby="import-file-hint"
                aria-invalid={fileError ? true : undefined}
              />
              <p id="import-file-hint" className="text-muted-foreground text-xs">
                {t("fileHint")}
              </p>
              {busy ? (
                <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
                  <Spinner />
                  {t("reading")}
                </p>
              ) : null}
              {fileError ? (
                <p role="alert" className="text-destructive text-sm">
                  {fileError}
                </p>
              ) : null}
              {file ? (
                <p role="status" className="text-sm">
                  {t("fileSummary", {
                    file: file.name,
                    rows: format.number(file.rows.length),
                    columns: format.number(file.headers.length),
                  })}
                </p>
              ) : null}
            </div>
            {fields.isError ? (
              <ErrorState error={fields.error} onRetry={() => void fields.refetch()} />
            ) : null}
          </div>
        ) : null}

        {step === "map" && file && fields.data ? (
          <MappingStep
            file={file}
            fields={fields.data}
            mapping={mapping}
            onChange={setMapping}
            disabled={busy}
          />
        ) : null}
        {step === "map" && fields.isPending ? <LoadingState /> : null}

        {(step === "review" || step === "import") && fields.data ? (
          <div className="flex flex-col gap-4">
            {step === "review" ? <p className="text-muted-foreground text-sm">{t("reviewText")}</p> : null}
            {finished && totals ? (
              <Alert>
                <CheckCircle2 />
                <AlertTitle>{t("doneTitle")}</AlertTitle>
                <AlertDescription>
                  <p>
                    {t("doneSummary", {
                      created: format.number(counts.created),
                      duplicates: format.number(counts.duplicate),
                      errors: format.number(counts.error),
                    })}
                  </p>
                  {counts.error > 0 ? <p>{t("doneErrors")}</p> : null}
                </AlertDescription>
              </Alert>
            ) : (
              <p role="status" className="text-sm font-medium">
                {t("summary", {
                  valid: format.number(counts.valid + counts.created),
                  duplicates: format.number(counts.duplicate),
                  errors: format.number(counts.error),
                })}
              </p>
            )}
            {fields.data.duplicates === null ? (
              <p className="text-muted-foreground text-sm">{t("duplicates_none")}</p>
            ) : null}
            <ReviewTable type={type} results={ordered} fields={fields.data.fields} />
            {runId && !finished && !busy ? (
              <p className="text-muted-foreground text-xs">{t("closeNote")}</p>
            ) : null}
          </div>
        ) : null}

        {progress ? (
          <div className="flex flex-col gap-2">
            <Progress value={percent} aria-label={t(step === "map" ? "step_review" : "step_import")} />
            <p role="status" aria-live="polite" className="text-muted-foreground text-sm">
              {t(step === "map" ? "reviewing" : "importing", {
                done: format.number(progress.done),
                total: format.number(progress.total),
              })}
            </p>
          </div>
        ) : null}

        <DialogFooter className="gap-2">
          {step === "upload" ? (
            <>
              <Button type="button" variant="outline" onClick={close} disabled={busy}>
                {tc("cancel")}
              </Button>
              <Button
                type="button"
                disabled={!file || busy || !fields.data}
                onClick={() => fields.data && toMapping(fields.data)}
              >
                <FileUp />
                {tc("next")}
              </Button>
            </>
          ) : null}
          {step === "map" ? (
            <>
              <Button type="button" variant="outline" onClick={() => setStep("upload")} disabled={busy}>
                {tc("back")}
              </Button>
              <Button type="button" onClick={() => void review()} disabled={busy || problems.length > 0}>
                {busy ? <Spinner /> : null}
                {t("review")}
              </Button>
            </>
          ) : null}
          {step === "review" ? (
            <>
              <Button type="button" variant="outline" onClick={() => setStep("map")} disabled={busy}>
                {tc("back")}
              </Button>
              <Button type="button" variant="outline" onClick={downloadErrors} disabled={counts.error === 0}>
                <Download />
                {t("downloadErrors")}
              </Button>
              <Button type="button" onClick={() => void runImport()} disabled={busy || pending.length === 0}>
                {pending.length === 0
                  ? t("nothingToImport")
                  : t("importValid", { count: format.number(pending.length) })}
              </Button>
            </>
          ) : null}
          {step === "import" ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={downloadErrors}
                disabled={busy || counts.error === 0}
              >
                <Download />
                {t("downloadErrors")}
              </Button>
              {!finished && !busy && pending.length > 0 ? (
                <Button type="button" onClick={() => void runImport()}>
                  {t("retry", { count: format.number(pending.length) })}
                </Button>
              ) : null}
              <Button
                type="button"
                variant={finished ? "default" : "outline"}
                onClick={close}
                disabled={busy}
              >
                {busy ? <Spinner /> : null}
                {tc("close")}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
