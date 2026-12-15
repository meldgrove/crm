import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { FORM_FIELD_TYPES, MAX_FIELD_OPTIONS, isChoiceType, type FormFieldType } from "@crm/shared/api/forms";
import { Button } from "@meldgrove/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Switch } from "@meldgrove/ui/switch";
import { Textarea } from "@meldgrove/ui/textarea";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { sameValues, useUnsavedChanges } from "@/lib/unsaved";
import { cn } from "@meldgrove/ui/utils";
import { messages } from "../messages";
import {
  fieldProblems,
  hasProblems,
  moveItem,
  newOption,
  withType,
  type DraftField,
  type DraftOption,
} from "../lib";

/** The options of a choice question: labels in order, add, remove and move. */
export function OptionsEditor({
  options,
  onChange,
  invalidKeys = [],
  error,
  disabled,
  idPrefix,
}: {
  options: DraftOption[];
  onChange: (options: DraftOption[]) => void;
  invalidKeys?: string[];
  /** Ids of the inputs (`<prefix>-option-<key>`) and the add button (`<prefix>-add-option`). */
  idPrefix: string;
  error?: string;
  disabled?: boolean;
}) {
  const t = useT(messages);
  const errorId = useId();
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  useEffect(() => {
    if (!focusKey) return;
    inputs.current.get(focusKey)?.focus();
    setFocusKey(null);
  }, [focusKey]);

  const add = () => {
    const option = newOption("");
    onChange([...options, option]);
    setFocusKey(option.key);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    // Enter in the last option adds the next one, as in most editors.
    if (event.key === "Enter") {
      event.preventDefault();
      if (index === options.length - 1 && options.length < MAX_FIELD_OPTIONS) add();
      else setFocusKey(options[index + 1]?.key ?? null);
    }
  };

  return (
    <FieldSet data-invalid={!!error}>
      <FieldLegend variant="label">{t("options")}</FieldLegend>
      <ol className="flex flex-col gap-2" aria-describedby={error ? errorId : undefined}>
        {options.map((option, index) => {
          const label = option.label.trim() || t("option", { number: index + 1 });
          return (
            <li key={option.key} className="flex items-center gap-1">
              <Input
                id={`${idPrefix}-option-${option.key}`}
                ref={(element) => {
                  if (element) inputs.current.set(option.key, element);
                  else inputs.current.delete(option.key);
                }}
                value={option.label}
                aria-label={t("option", { number: index + 1 })}
                aria-invalid={invalidKeys.includes(option.key) || undefined}
                disabled={disabled}
                maxLength={200}
                onKeyDown={(event) => onKeyDown(event, index)}
                onChange={(event) =>
                  onChange(
                    options.map((item) =>
                      item.key === option.key ? { ...item, label: event.target.value } : item,
                    ),
                  )
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("moveOptionUp", { label })}
                disabled={disabled || index === 0}
                onClick={() => onChange(moveItem(options, index, index - 1))}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("moveOptionDown", { label })}
                disabled={disabled || index === options.length - 1}
                onClick={() => onChange(moveItem(options, index, index + 1))}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("removeOption", { label })}
                disabled={disabled}
                onClick={() => {
                  onChange(options.filter((item) => item.key !== option.key));
                  setFocusKey(options[index + 1]?.key ?? options[index - 1]?.key ?? null);
                }}
              >
                <X />
              </Button>
            </li>
          );
        })}
      </ol>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
      <div>
        <Button
          id={`${idPrefix}-add-option`}
          type="button"
          variant="outline"
          size="sm"
          onClick={add}
          disabled={disabled || options.length >= MAX_FIELD_OPTIONS}
        >
          <Plus />
          {t("addOption")}
        </Button>
      </div>
    </FieldSet>
  );
}

export type FieldDialogProps = {
  /** The question being edited; null closes the dialog. */
  field: DraftField | null;
  isNew: boolean;
  /** The question may have answers: its type stays. */
  typeLocked?: boolean;
  onApply: (field: DraftField) => void;
  onClose: () => void;
};

/** Edits one question: type, wording, help text, required, options. Applies to the draft. */
export function FieldDialog({ field, isNew, typeLocked, onApply, onClose }: FieldDialogProps) {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const [draft, setDraft] = useState<DraftField | null>(field);
  const [showErrors, setShowErrors] = useState(false);
  useUnsavedChanges(field !== null && draft !== null && !sameValues(draft, field));
  useEffect(() => {
    setDraft(field);
    setShowErrors(false);
  }, [field]);

  if (!draft) {
    return (
      <Dialog open={false} onOpenChange={() => onClose()}>
        <DialogContent />
      </Dialog>
    );
  }
  const problems = fieldProblems(draft, t);
  const visible = showErrors ? problems : {};
  const set = (patch: Partial<DraftField>) => setDraft({ ...draft, ...patch });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (hasProblems(problems)) {
      setShowErrors(true);
      const invalidOption = problems.optionKeys?.[0];
      document
        .getElementById(
          problems.label
            ? `${id}-label`
            : invalidOption
              ? `${id}-option-${invalidOption}`
              : `${id}-add-option`,
        )
        ?.focus();
      return;
    }
    onApply({
      ...draft,
      label: draft.label.trim(),
      description: draft.description.trim(),
      options: draft.options.map((option) => ({ ...option, label: option.label.trim() })),
    });
  };

  return (
    <Dialog open={Boolean(field)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{isNew ? t("newQuestion") : t("editQuestion")}</DialogTitle>
            <DialogDescription className="sr-only">{t("question")}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`${id}-type`}>{t("type")}</FieldLabel>
              <Select
                value={draft.type}
                disabled={typeLocked}
                onValueChange={(type) => setDraft(withType(draft, type as FormFieldType, t))}
              >
                <SelectTrigger
                  id={`${id}-type`}
                  className="w-full"
                  aria-describedby={typeLocked ? `${id}-type-hint` : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FORM_FIELD_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {t(`type_${type}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {typeLocked ? (
                <FieldDescription id={`${id}-type-hint`}>{t("typeLocked")}</FieldDescription>
              ) : null}
            </Field>
            <Field data-invalid={!!visible.label}>
              <FieldLabel htmlFor={`${id}-label`}>{t("question")}</FieldLabel>
              <Input
                id={`${id}-label`}
                value={draft.label}
                maxLength={500}
                placeholder={t("questionPlaceholder")}
                autoFocus
                aria-invalid={visible.label ? true : undefined}
                aria-describedby={visible.label ? `${id}-label-error` : undefined}
                onChange={(event) => set({ label: event.target.value })}
              />
              {visible.label ? <FieldError id={`${id}-label-error`}>{visible.label}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-description`}>
                {t("helpText")} <span className="text-muted-foreground font-normal">({tc("optional")})</span>
              </FieldLabel>
              <Textarea
                id={`${id}-description`}
                value={draft.description}
                rows={2}
                maxLength={2000}
                onChange={(event) => set({ description: event.target.value })}
              />
            </Field>
            <Field orientation="horizontal">
              <Switch
                id={`${id}-required`}
                checked={draft.required}
                aria-describedby={`${id}-required-hint`}
                onCheckedChange={(required) => set({ required })}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-required`}>{t("required")}</FieldLabel>
                <FieldDescription id={`${id}-required-hint`}>{t("requiredHint")}</FieldDescription>
              </FieldContent>
            </Field>
            {isChoiceType(draft.type) ? (
              <OptionsEditor
                options={draft.options}
                onChange={(options) => set({ options })}
                invalidKeys={visible.optionKeys}
                error={visible.options}
                idPrefix={id}
              />
            ) : null}
          </FieldGroup>
          <DialogFooter className={cn("gap-2")}>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit">{t("apply")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
