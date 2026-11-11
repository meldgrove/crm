import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { ListChecks, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  REGISTRATION_FIELD_TYPES,
  type Event,
  type RegistrationField,
  type RegistrationFieldType,
} from "@crm/shared/api/events";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { EmptyState } from "@/components/states";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useInvalidateEvents } from "../api";
import { eventMessages } from "../messages";
import { moved, ReorderButtons } from "./sessions-tab";

type Option = { value: string; label: string };
const hasOptions = (type: RegistrationFieldType) => type === "select" || type === "multi_select";

/** A value from a label, for new options ("Extra large" → "extra_large"). */
function valueFrom(label: string, taken: Set<string>): string {
  const base =
    label
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 50) || "option";
  let value = base;
  for (let n = 2; taken.has(value); n++) value = `${base}_${n}`;
  return value;
}

function QuestionDialog(props: { event: Event; question: RegistrationField | null; onClose: () => void }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const invalidate = useInvalidateEvents();
  const [label, setLabel] = useState(props.question?.label ?? "");
  const [key, setKey] = useState("");
  const [type, setType] = useState<RegistrationFieldType>(props.question?.type ?? "text");
  const [required, setRequired] = useState(props.question?.isRequired ?? false);
  const [options, setOptions] = useState<Option[]>(props.question?.options ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      props.question
        ? api.patch(`/events/${props.event.id}/registration-fields/${props.question.id}`, body)
        : api.post(`/events/${props.event.id}/registration-fields`, body),
    onSuccess: async () => {
      toast.success(t("questionSaved"));
      await invalidate();
      props.onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.fields) {
        setErrors(
          Object.fromEntries(Object.entries(error.fields).map(([field, list]) => [field, list.join(" ")])),
        );
      }
      toast.error(errorMessage(error));
    },
  });

  const setOption = (index: number, patch: Partial<Option>) =>
    setOptions((current) => current.map((option, at) => (at === index ? { ...option, ...patch } : option)));

  const submit = (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!label.trim()) {
      setErrors({ label: t("titleRequired") });
      return;
    }
    const cleanOptions = options
      .map((option) => ({ value: option.value.trim(), label: option.label.trim() }))
      .filter((option) => option.label);
    const taken = new Set(cleanOptions.map((option) => option.value).filter(Boolean));
    const withValues = cleanOptions.map((option) => {
      if (option.value) return option;
      const value = valueFrom(option.label, taken);
      taken.add(value);
      return { ...option, value };
    });
    save.mutate({
      label: label.trim(),
      type,
      isRequired: required,
      ...(hasOptions(type) ? { options: withValues } : {}),
      ...(!props.question && key.trim() ? { key: key.trim() } : {}),
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{props.question ? t("editQuestion") : t("addQuestion")}</DialogTitle>
          </DialogHeader>
          <FieldGroup className="gap-4">
            <Field data-invalid={!!errors.label}>
              <FieldLabel htmlFor="question-label">
                {t("questionLabel")}
                <span aria-hidden> *</span>
              </FieldLabel>
              <Input
                id="question-label"
                value={label}
                required
                onChange={(change) => setLabel(change.target.value)}
              />
              {errors.label ? <FieldError>{errors.label}</FieldError> : null}
            </Field>
            <Field data-invalid={!!errors.key}>
              <FieldLabel htmlFor="question-key">{t("questionKey")}</FieldLabel>
              <Input
                id="question-key"
                value={props.question ? props.question.key : key}
                readOnly={Boolean(props.question)}
                className="font-mono"
                aria-describedby="question-key-hint"
                onChange={(change) => setKey(change.target.value.toLowerCase())}
              />
              <FieldDescription id="question-key-hint">{t("questionKeyHint")}</FieldDescription>
              {errors.key ? <FieldError>{errors.key}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="question-type">{t("questionType")}</FieldLabel>
              <Select value={type} onValueChange={(value) => setType(value as RegistrationFieldType)}>
                <SelectTrigger id="question-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REGISTRATION_FIELD_TYPES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {t(`type_${item}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {hasOptions(type) ? (
              <FieldSet className="gap-2" data-invalid={!!errors.options}>
                <FieldLegend variant="label">{t("options")}</FieldLegend>
                {options.map((option, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <Input
                      aria-label={`${t("optionLabel")} ${index + 1}`}
                      placeholder={t("optionLabel")}
                      value={option.label}
                      onChange={(change) => setOption(index, { label: change.target.value })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("removeOption", { name: option.label || String(index + 1) })}
                      onClick={() => setOptions((current) => current.filter((_, at) => at !== index))}
                    >
                      <X />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  onClick={() => setOptions((current) => [...current, { value: "", label: "" }])}
                >
                  <Plus />
                  {t("addOption")}
                </Button>
                {errors.options ? <FieldError>{errors.options}</FieldError> : null}
              </FieldSet>
            ) : null}
            <Field orientation="horizontal">
              <Switch id="question-required" checked={required} onCheckedChange={setRequired} />
              <FieldLabel htmlFor="question-required">{t("requiredQuestion")}</FieldLabel>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function QuestionsTab({ event, canWrite }: { event: Event; canWrite: boolean }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const invalidate = useInvalidateEvents();
  const [editing, setEditing] = useState<RegistrationField | "new" | null>(null);
  const [removing, setRemoving] = useState<RegistrationField | null>(null);
  const questions = event.registrationFields;
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post(`/events/${event.id}/registration-fields/order`, { ids }),
    onSuccess: () => invalidate(),
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground text-sm">{t("builtInFields")}</p>
        {canWrite ? (
          <Button type="button" size="sm" className="w-fit" onClick={() => setEditing("new")}>
            <Plus />
            {t("addQuestion")}
          </Button>
        ) : null}
      </div>
      {questions.length === 0 ? (
        <EmptyState icon={<ListChecks />} title={t("noQuestions")} description={t("noQuestionsText")} />
      ) : (
        <ol className="flex flex-col gap-3">
          {questions.map((question, index) => (
            <li key={question.id}>
              <Card>
                <CardContent className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium break-words">
                      {question.label}
                      {question.isRequired ? <span aria-hidden> *</span> : null}
                    </p>
                    <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="outline">{t(`type_${question.type}`)}</Badge>
                      <code>{question.key}</code>
                      {question.isRequired ? <span>{t("requiredQuestion")}</span> : null}
                      {question.options.length > 0 ? (
                        <span className="truncate">
                          {question.options.map((option) => option.label).join(", ")}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {canWrite ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <ReorderButtons
                        name={question.label}
                        index={index}
                        count={questions.length}
                        disabled={reorder.isPending}
                        onMove={(from, to) =>
                          reorder.mutate(
                            moved(
                              questions.map((item) => item.id),
                              from,
                              to,
                            ),
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${tc("edit")}: ${question.label}`}
                        onClick={() => setEditing(question)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${tc("delete")}: ${question.label}`}
                        onClick={() => setRemoving(question)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}
      {editing ? (
        <QuestionDialog
          key={editing === "new" ? "new" : editing.id}
          event={event}
          question={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("deleteQuestionTitle", { name: removing?.label ?? "" })}
        description={t("deleteQuestionText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          try {
            await api.delete(`/events/${event.id}/registration-fields/${removing!.id}`);
            toast.success(t("questionDeleted"));
            await invalidate();
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
    </div>
  );
}
