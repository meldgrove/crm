import { useState } from "react";
import { toast } from "sonner";
import type { Form } from "@crm/shared/api/forms";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Spinner } from "@meldgrove/ui/spinner";
import { DraftConflict, useDraft } from "@/components/draft";
import { useFieldCatalog } from "@/components/records/hooks";
import { useT } from "@/i18n";
import { ApiError, errorMessage } from "@/lib/api";
import { useUpdateForm } from "../api";
import { messages } from "../messages";
import {
  contactTargets,
  draftFromForm,
  fieldProblems,
  hasProblems,
  targetLabel,
  toInputs,
  type DraftField,
} from "../lib";
import { FieldEditor } from "./field-editor";
import { FormPreview } from "./form-preview";

const NO_ERRORS: { byField: Record<string, string[]>; general: string[] } = { byField: {}, general: [] };

const serialize = (fields: DraftField[]) => JSON.stringify(toInputs(fields));

/** Server field errors (`fields.<index>.<property>`) by question id; the rest for the whole form. */
function splitErrors(error: unknown, fields: DraftField[]) {
  const byField: Record<string, string[]> = {};
  const general: string[] = [];
  if (!(error instanceof ApiError) || !error.fields) return { byField, general: [errorMessage(error)] };
  for (const [key, list] of Object.entries(error.fields)) {
    const match = /^fields\.(\d+)/.exec(key);
    const field = match ? fields[Number(match[1])] : undefined;
    if (field) (byField[field.id] ??= []).push(...list);
    else general.push(...list);
  }
  return { byField, general };
}

/** The Build tab: edit the questions on a draft, preview them, save. */
export function BuildTab({ form, canWrite }: { form: Form; canWrite: boolean }) {
  const t = useT(messages);
  const update = useUpdateForm(form.id);
  const catalog = useFieldCatalog("contact", form.contactMode === "contact");
  const questions = useDraft(form, (saved = form) => draftFromForm(saved.fields), {
    // The options of a draft have keys of their own, which are new each time.
    same: (a, b) => serialize(a) === serialize(b),
  });
  const { values: draft, dirty, conflict } = questions;
  const [errors, setErrors] = useState(NO_ERRORS);

  const targets = catalog.data ? contactTargets(catalog.data.fields, t) : [];
  const fills =
    form.contactMode === "contact"
      ? Object.fromEntries(
          Object.entries(form.contactMapping).map(([fieldId, target]) => [
            fieldId,
            targetLabel(target, targets),
          ]),
        )
      : {};
  const savedIds = new Set(form.fields.map((field) => field.id));
  const lockedTypes = form.submissionCount > 0 ? savedIds : new Set<string>();

  const save = async () => {
    const problems = Object.fromEntries(
      draft.flatMap((field) => {
        const found = fieldProblems(field, t);
        return hasProblems(found)
          ? [[field.id, [found.label, found.options].filter((item): item is string => !!item)]]
          : [];
      }),
    );
    if (Object.keys(problems).length) {
      setErrors({ byField: problems, general: [t("hasErrors")] });
      return;
    }
    setErrors(NO_ERRORS);
    try {
      await questions.save((fields) => update.mutateAsync({ fields: toInputs(fields) }));
      toast.success(t("savedQuestions"));
    } catch (error) {
      setErrors(splitErrors(error, draft));
      toast.error(errorMessage(error));
    }
  };
  const discard = () => {
    questions.reset();
    setErrors(NO_ERRORS);
  };
  const reload = async () => {
    await questions.reload();
    setErrors(NO_ERRORS);
  };

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {!canWrite ? (
          <Alert>
            <AlertDescription>{t("readOnly")}</AlertDescription>
          </Alert>
        ) : form.status === "published" ? (
          <Alert>
            <AlertDescription>{t("liveNotice")}</AlertDescription>
          </Alert>
        ) : null}
        {errors.general.length ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{t("hasErrors")}</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4">
                {[...new Set(errors.general)].map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        <FieldEditor
          fields={draft}
          onChange={(fields) => questions.setValues(() => fields)}
          readOnly={!canWrite}
          fills={fills}
          errors={errors.byField}
          lockedTypes={lockedTypes}
        />
        {form.removedFields.length ? (
          <p className="text-muted-foreground text-sm">
            {t("removedQuestions", { count: form.removedFields.length })}
          </p>
        ) : null}
        {conflict ? <DraftConflict onReload={reload} /> : null}
        {canWrite && dirty ? (
          <div
            className="bg-background/95 sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 shadow-sm"
            role="region"
            aria-label={t("unsaved")}
          >
            <span className="text-sm font-medium">{t("unsaved")}</span>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={discard} disabled={update.isPending}>
                {t("discard")}
              </Button>
              <Button type="button" onClick={() => void save()} disabled={update.isPending || conflict}>
                {update.isPending ? <Spinner /> : null}
                {t("saveChanges")}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:self-start">
        <div>
          <h2 className="text-lg font-semibold">{t("preview")}</h2>
          <p className="text-muted-foreground text-sm">{t("previewText")}</p>
        </div>
        <FormPreview title={form.title} description={form.description} fields={draft} />
      </div>
    </div>
  );
}
