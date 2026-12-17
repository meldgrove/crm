import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Download, Inbox, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  SUBMISSION_OUTCOME_FILTERS,
  type Form,
  type FormSubmission,
  type SubmissionExport,
  type SubmissionOutcomeFilter,
} from "@crm/shared/api/forms";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@meldgrove/ui/sheet";
import { Spinner } from "@meldgrove/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { useDebounced } from "@/components/records/hooks";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { useDeleteSubmission, useSubmission, useSubmissions } from "../api";
import { messages } from "../messages";
import { answerText } from "../lib";
import { OutcomeBadge } from "./labels";

const ALL = "all";

/** The contact of a submission: a link, the outcome, or that there is none. */
export function SubmissionContact({
  submission,
}: {
  submission: Pick<FormSubmission, "contact" | "contactOutcome">;
}) {
  const t = useT(messages);
  if (!submission.contactOutcome)
    return <span className="text-muted-foreground text-sm">{t("outcome_none")}</span>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {submission.contact ? (
        <Link
          to="/contacts/$id"
          params={{ id: submission.contact.id }}
          className="font-medium underline-offset-4 hover:underline"
        >
          {submission.contact.label}
        </Link>
      ) : (
        <span className="text-muted-foreground text-sm">{t("hiddenContact")}</span>
      )}
      <OutcomeBadge outcome={submission.contactOutcome} />
    </div>
  );
}

/** The first answers of a submission as one line. */
function Summary({ form, submission }: { form: Form; submission: FormSubmission }) {
  const t = useT(messages);
  const format = useFormatter();
  const parts = [...form.fields, ...form.removedFields]
    .filter((field) => Object.hasOwn(submission.answers, field.id))
    .slice(0, 3)
    .map((field) => answerText(field, submission.answers[field.id], t, format.number));
  return <span className="line-clamp-2 break-words">{parts.join(" · ")}</span>;
}

function SubmissionSheet({
  form,
  submissionId,
  onClose,
}: {
  form: Form;
  submissionId: string | undefined;
  onClose: () => void;
}) {
  const t = useT(messages);
  const format = useFormatter();
  const submission = useSubmission(submissionId);
  const remove = useDeleteSubmission();
  const [confirming, setConfirming] = useState(false);
  const canDelete = useHasRole("member") && levelAtLeast(form.access, "manage");
  const data = submission.data;
  const fields = data
    ? [...data.fields.filter((field) => !field.removed), ...data.fields.filter((field) => field.removed)]
    : [];

  const destroy = async () => {
    if (!submissionId) return;
    try {
      await remove.mutateAsync(submissionId);
      toast.success(t("submissionDeleted"));
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <Sheet open={Boolean(submissionId)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("submission")}</SheetTitle>
          <SheetDescription>
            {data ? <time dateTime={data.createdAt}>{format.dateTime(data.createdAt)}</time> : null}
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-5 px-4">
          {submission.isPending ? (
            <LoadingState />
          ) : submission.isError ? (
            <ErrorState error={submission.error} onRetry={() => void submission.refetch()} />
          ) : (
            <>
              <section className="grid gap-1.5">
                <h3 className="text-sm font-medium">{t("contact")}</h3>
                <SubmissionContact submission={data!} />
                {data!.contactOutcome === "matched" ? (
                  <p className="text-muted-foreground text-sm">{t("unverifiedHint")}</p>
                ) : null}
              </section>
              <section className="grid gap-1.5">
                <h3 className="text-sm font-medium">{t("answers")}</h3>
                <dl className="grid gap-3">
                  {fields.map((field) => {
                    const answered = Object.hasOwn(data!.answers, field.id);
                    if (field.removed && !answered) return null;
                    return (
                      <div key={field.id} className="grid gap-0.5">
                        <dt className="text-muted-foreground text-xs">
                          {field.label}
                          {field.removed ? ` (${t("removedQuestion")})` : null}
                        </dt>
                        <dd className="text-sm break-words whitespace-pre-line">
                          {answered ? (
                            answerText(field, data!.answers[field.id], t, format.number)
                          ) : (
                            <span className="text-muted-foreground">{t("noAnswer")}</span>
                          )}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
              <p className="text-muted-foreground text-xs">
                {t("language")}:{" "}
                {data!.locale === "de" || data!.locale === "en"
                  ? t(`language_${data!.locale}`)
                  : data!.locale}
              </p>
            </>
          )}
        </div>
        {canDelete && data ? (
          <SheetFooter>
            <Button type="button" variant="destructive" onClick={() => setConfirming(true)}>
              <Trash2 />
              {t("deleteSubmission")}
            </Button>
          </SheetFooter>
        ) : null}
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t("deleteSubmissionTitle")}
          description={t("deleteSubmissionText")}
          confirmLabel={t("deleteSubmission")}
          destructive
          onConfirm={destroy}
        />
      </SheetContent>
    </Sheet>
  );
}

/** The Submissions tab: newest first, search and filter, export, details in a side sheet. */
export function SubmissionsTab({
  form,
  selected,
  onSelect,
}: {
  form: Form;
  selected: string | undefined;
  onSelect: (id: string | undefined) => void;
}) {
  const t = useT(messages);
  const format = useFormatter();
  const isMember = useHasRole("member");
  const [query, setQuery] = useState("");
  const [outcome, setOutcome] = useState<SubmissionOutcomeFilter | undefined>();
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const q = useDebounced(query.trim(), 300);
  const submissions = useSubmissions(form.id, { q: q || undefined, outcome, page });
  const pages = submissions.data
    ? Math.max(1, Math.ceil(submissions.data.total / submissions.data.pageSize))
    : 1;
  const filtered = Boolean(q || outcome);

  const runExport = async () => {
    setExporting(true);
    const toastId = toast.loading(t("exporting"));
    try {
      const body: SubmissionExport = { ...(q ? { q } : {}), ...(outcome ? { outcome } : {}) };
      await api.download(`/forms/${form.id}/submissions/export`, body, "submissions.csv");
      toast.success(t("exportDone"), { id: toastId });
    } catch (error) {
      toast.error(errorMessage(error), { id: toastId });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          type="search"
          value={query}
          placeholder={t("searchAnswers")}
          aria-label={t("searchAnswers")}
          className="sm:max-w-xs"
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }}
        />
        <Select
          value={outcome ?? ALL}
          onValueChange={(value) => {
            setOutcome(value === ALL ? undefined : (value as SubmissionOutcomeFilter));
            setPage(1);
          }}
        >
          <SelectTrigger className="w-full sm:w-48" aria-label={t("contact")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allOutcomes")}</SelectItem>
            {SUBMISSION_OUTCOME_FILTERS.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`outcome_${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isMember ? (
          <Button
            type="button"
            variant="outline"
            className="sm:ml-auto"
            disabled={exporting || !submissions.data?.total}
            onClick={() => void runExport()}
          >
            {exporting ? <Spinner /> : <Download />}
            {t("exportCsv")}
          </Button>
        ) : null}
      </div>
      {submissions.isPending ? (
        <LoadingState />
      ) : submissions.isError ? (
        <ErrorState error={submissions.error} onRetry={() => void submissions.refetch()} />
      ) : submissions.data.items.length === 0 ? (
        filtered ? (
          <p className="text-muted-foreground py-8 text-center text-sm">{t("noSubmissionMatches")}</p>
        ) : (
          <EmptyState icon={<Inbox />} title={t("noSubmissions")} description={t("noSubmissionsText")} />
        )
      ) : (
        <>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("submittedAt")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("answers")}</TableHead>
                  <TableHead>{t("contact")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {submissions.data.items.map((submission) => (
                  <TableRow
                    key={submission.id}
                    data-state={selected === submission.id ? "selected" : undefined}
                  >
                    <TableCell className="align-top">
                      <button
                        type="button"
                        className="focus-visible:ring-ring rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-2"
                        aria-label={t("openSubmission", { time: format.dateTime(submission.createdAt) })}
                        onClick={() => onSelect(submission.id)}
                      >
                        <time dateTime={submission.createdAt}>{format.dateTime(submission.createdAt)}</time>
                      </button>
                    </TableCell>
                    <TableCell className="hidden max-w-md align-top whitespace-normal md:table-cell">
                      <Summary form={form} submission={submission} />
                    </TableCell>
                    <TableCell className="align-top whitespace-normal">
                      <SubmissionContact submission={submission} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground text-sm">
              {submissions.data.total === 1
                ? t("submissionTotalOne")
                : t("submissionTotal", { count: format.number(submissions.data.total) })}
            </span>
            {pages > 1 ? (
              <nav className="flex items-center gap-2" aria-label={t("submissions")}>
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  <ChevronLeft />
                  {t("previous")}
                </Button>
                <span className="text-muted-foreground text-sm">{t("pageOf", { page, pages })}</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  {t("next")}
                  <ChevronRight />
                </Button>
              </nav>
            ) : null}
          </div>
        </>
      )}
      <SubmissionSheet form={form} submissionId={selected} onClose={() => onSelect(undefined)} />
    </div>
  );
}
