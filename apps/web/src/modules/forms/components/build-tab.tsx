import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { Form } from "@crm/shared/api/forms";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Spinner } from "@meldgrove/ui/spinner";
import { useFieldCatalog } from "@/components/records/hooks";
import { useT } from "@/i18n";
import { ApiError, errorMessage } from "@/lib/api";
import { useUnsavedChanges } from "@/lib/unsaved";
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
  const saved = useMemo(() => draftFromForm(form.fields), [form.fields]);
  const [draft, setDraft] = useState<DraftField[]>(saved);
  const [baseline, setBaseline] = useState(() => serialize(saved));
  const [errors, setErrors] = useState<{ byField: Record<string, string[]>; general: string[] }>({
    byField: {},
    general: [],
  });
  const dirty = serialize(draft) !== baseline;
  useUnsavedChanges(dirty);

  // Take changes saved elsewhere unless there are unsaved edits here.
  useEffect(() => {
    const next = serialize(saved);
    if (next !== baseline && !dirty) {
      setDraft(saved);
      setBaseline(next);
    }
  }, [saved, baseline, dirty]);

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
    setErrors({ byField: {}, general: [] });
    try {
      const result = await update.mutateAsync({ fields: toInputs(draft) });
      const next = draftFromForm(result.fields);
      setDraft(next);
      setBaseline(serialize(next));
      toast.success(t("savedQuestions"));
    } catch (error) {
      setErrors(splitErrors(error, draft));
      toast.error(errorMessage(error));
    }
  };
  const discard = () => {
    setDraft(saved);
    setBaseline(serialize(saved));
    setErrors({ byField: {}, general: [] });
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
          onChange={setDraft}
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
              <Button type="button" onClick={() => void save()} disabled={update.isPending}>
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
