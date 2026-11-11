import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, errorMessage } from "@/lib/api";
import { customKeyOf, isCustomKey, isRef, sameValue } from "@/lib/records";
import { cn } from "@/lib/utils";
import { DateTimeInput, NumberInput } from "./field-input";
import { FieldValue } from "./field-value";
import { OptionChecklist, SingleOptionSelect, choosableOptions } from "./option-select";
import { TeamPicker, UserPicker } from "./pickers";
import { TagInput } from "./tag-input";
import { recordMessages } from "./messages";

/** The message of a failed save for one field: its field error, else the error message. */
export function fieldErrorMessage(error: unknown, key: string): string {
  if (error instanceof ApiError && error.fields) {
    const candidates = [key, customKeyOf(key), isCustomKey(key) ? `customFields.${customKeyOf(key)}` : ""];
    for (const candidate of candidates) {
      const messages = candidate ? error.fields[candidate] : undefined;
      if (messages?.length) return messages.join(" ");
    }
  }
  return errorMessage(error);
}

export type InlineFieldProps = {
  field: FieldDescriptor;
  value: unknown;
  /** Other values of the record (currency codes). */
  values?: Record<string, unknown>;
  /** The person may edit this value here. */
  editable: boolean;
  /** Show a lock: the record is writable but this field is not. */
  locked?: boolean;
  /** Saves the value; throws ApiError on failure. */
  onSave: (value: unknown) => Promise<void>;
  /** Called after a 409 (edited elsewhere), e.g. to reload. */
  onConflict?: () => void;
  /** `cell`: one line in a list; `field`: a property row on a detail page. */
  variant?: "cell" | "field";
  className?: string;
};

type Mode = "view" | "edit" | "saving" | "failed";

/**
 * A value that turns into its editor: Enter or Space (or a click) edits,
 * Enter saves simple inputs, Escape discards, leaving the editor saves.
 * Failed saves keep the draft with Retry and Discard; a 409 reloads.
 */
export function InlineField(props: InlineFieldProps) {
  const { field, value, editable, variant = "cell" } = props;
  const t = useT(recordMessages);
  const tc = useT(common);
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState<unknown>(value);
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const busy = useRef(false);
  const refocus = useRef(false);
  const viewRef = useRef<HTMLDivElement>(null);
  const compact = variant === "cell";
  const uid = useId();
  // The accessible name of the edit button is the action plus the visible value
  // ("Edit Email ada@example.org"): screen readers announce the value, and speech
  // input can use the words people see (WCAG 2.5.3).
  const actionLabel = (
    <span id={`${uid}-action`} hidden>
      {t("editField", { label: field.label })}
    </span>
  );

  useEffect(() => {
    if (mode === "view" && refocus.current) {
      refocus.current = false;
      viewRef.current?.focus();
    }
  }, [mode]);

  const start = (initial: unknown = value) => {
    if (!editable) return;
    setDraft(initial);
    setInputError(null);
    setMode("edit");
  };

  const cancel = (focus = true) => {
    if (busy.current) return;
    refocus.current = focus;
    setError(null);
    setInputError(null);
    setDraft(value);
    setMode("view");
  };

  const commit = async (next: unknown, focus = false) => {
    if (busy.current) return;
    if (sameValue(next, value)) {
      cancel(focus);
      return;
    }
    busy.current = true;
    refocus.current = focus;
    setDraft(next);
    setError(null);
    setMode("saving");
    try {
      await props.onSave(next);
      setMode("view");
    } catch (failure) {
      // Only a 409 without field errors means the record changed meanwhile.
      if (failure instanceof ApiError && failure.status === 409 && !failure.fields) {
        toast.error(t("conflict"));
        props.onConflict?.();
        setDraft(value);
        setMode("view");
      } else {
        refocus.current = false;
        setError(fieldErrorMessage(failure, field.key));
        setMode("failed");
      }
    } finally {
      busy.current = false;
    }
  };

  const label = field.label;
  const display = (shown: unknown, plain = true) => (
    <FieldValue field={field} value={shown} values={props.values} plain={plain} compact={compact} />
  );

  // Booleans toggle and save directly.
  if (field.kind === "boolean" && editable && mode !== "failed") {
    return (
      <div className={cn("flex items-center gap-2", props.className)}>
        <Checkbox
          checked={(mode === "saving" ? draft : value) === true}
          disabled={mode === "saving"}
          aria-label={t("editField", { label })}
          onCheckedChange={(checked) => void commit(checked === true)}
        />
        {mode === "saving" ? <Spinner className="size-3" /> : null}
      </div>
    );
  }

  if (mode === "view") {
    if (!editable) {
      return (
        <div className={cn("flex min-w-0 items-center gap-1", props.className)}>
          <div className="min-w-0 flex-1">{display(value, false)}</div>
          {props.locked ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="text-muted-foreground shrink-0"
                  role="img"
                  tabIndex={0}
                  aria-label={t("locked", { label })}
                >
                  <Lock className="size-3.5" aria-hidden />
                </span>
              </TooltipTrigger>
              <TooltipContent>{t("locked", { label })}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      );
    }
    return (
      <>
        {actionLabel}
        <div
          ref={viewRef}
          id={`${uid}-value`}
          role="button"
          tabIndex={0}
          aria-labelledby={`${uid}-action ${uid}-value`}
          className={cn(
            "hover:bg-accent/60 focus-visible:ring-ring -mx-1 min-h-7 min-w-0 cursor-text rounded-sm px-1 py-0.5 outline-none focus-visible:ring-2",
            props.className,
          )}
          onClick={() => start()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              start();
            }
          }}
        >
          {display(value)}
        </div>
      </>
    );
  }

  if (mode === "saving") {
    return (
      <div
        className={cn("flex min-h-7 min-w-0 items-center gap-2 opacity-70", props.className)}
        aria-busy="true"
      >
        <div className="min-w-0 flex-1">{display(draft)}</div>
        <Spinner className="size-3 shrink-0" aria-label={tc("saving")} />
      </div>
    );
  }

  if (mode === "failed") {
    return (
      <div
        className={cn(
          "border-destructive flex min-w-0 flex-col gap-1 rounded-sm border p-1",
          props.className,
        )}
      >
        {actionLabel}
        <button
          type="button"
          id={`${uid}-value`}
          className="min-w-0 text-left"
          aria-labelledby={`${uid}-action ${uid}-value`}
          onClick={() => start(draft)}
        >
          {display(draft)}
        </button>
        <p role="alert" className="text-destructive text-xs">
          {t("saveFailed", { label })}: {error}
        </p>
        <div className="flex gap-1">
          <Button type="button" size="xs" onClick={() => void commit(draft, true)}>
            {tc("retry")}
          </Button>
          <Button type="button" size="xs" variant="outline" onClick={() => cancel(true)}>
            {tc("discard")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <InlineEditor
      field={field}
      original={value}
      draft={draft}
      setDraft={setDraft}
      inputError={inputError}
      setInputError={setInputError}
      commit={(next, focus) => void commit(next, focus)}
      cancel={() => cancel(true)}
      className={props.className}
      anchor={<div className="min-h-7 min-w-0">{display(draft)}</div>}
    />
  );
}

type EditorProps = {
  field: FieldDescriptor;
  /** The saved value (archived options it holds stay choosable). */
  original: unknown;
  draft: unknown;
  setDraft: (value: unknown) => void;
  inputError: string | null;
  setInputError: (message: string | null) => void;
  commit: (value: unknown, focus?: boolean) => void;
  cancel: () => void;
  anchor: ReactNode;
  className?: string;
};

function InlineEditor({
  field,
  original,
  draft,
  setDraft,
  inputError,
  setInputError,
  commit,
  cancel,
  anchor,
  className,
}: EditorProps) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const chose = useRef(false);
  const errorId = `${field.key}-inline-error`;
  const label = t("editField", { label: field.label });

  const keys = (event: KeyboardEvent, submit: () => void, multiline = false) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === "Enter" && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  const errorText = inputError ? (
    <p id={errorId} role="alert" className="text-destructive mt-1 text-xs">
      {inputError}
    </p>
  ) : null;
  const inputProps = {
    autoFocus: true,
    "aria-label": label,
    "aria-invalid": inputError ? true : undefined,
    "aria-describedby": inputError ? errorId : undefined,
    className: "h-8",
  };

  switch (field.kind) {
    case "text":
    case "email":
    case "phone":
    case "url":
    case "date": {
      const submit = (focus: boolean) =>
        commit(typeof draft === "string" && draft.trim() ? draft.trim() : null, focus);
      return (
        <div className={className}>
          <Input
            {...inputProps}
            type={
              field.kind === "date"
                ? "date"
                : field.kind === "email"
                  ? "email"
                  : field.kind === "url"
                    ? "url"
                    : "text"
            }
            value={typeof draft === "string" ? draft : ""}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => keys(event, () => submit(true))}
            onBlur={() => submit(false)}
          />
        </div>
      );
    }
    case "textarea":
      return (
        <div className={className}>
          <Textarea
            {...inputProps}
            className="min-h-20"
            value={typeof draft === "string" ? draft : ""}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) =>
              keys(event, () => commit(typeof draft === "string" && draft.trim() ? draft : null, true), true)
            }
            onBlur={() => commit(typeof draft === "string" && draft.trim() ? draft : null)}
          />
        </div>
      );
    case "number":
    case "currency": {
      const submit = (focus: boolean) => {
        if (typeof draft === "number" && Number.isNaN(draft)) {
          setInputError(t("invalidNumber"));
          return;
        }
        commit(draft ?? null, focus);
      };
      return (
        <div className={className}>
          <NumberInput
            {...inputProps}
            value={typeof draft === "number" && !Number.isNaN(draft) ? draft : null}
            onChange={(next) => {
              setInputError(null);
              setDraft(next);
            }}
            onKeyDown={(event) => keys(event, () => submit(true))}
            onBlur={() => submit(false)}
          />
          {errorText}
        </div>
      );
    }
    case "datetime": {
      const submit = (focus: boolean) => {
        if (draft === "") {
          setInputError(t("invalidTime"));
          return;
        }
        commit(draft ?? null, focus);
      };
      return (
        <div className={className}>
          <DateTimeInput
            {...inputProps}
            value={typeof draft === "string" && draft ? draft : null}
            onChange={(next) => {
              setInputError(null);
              setDraft(next);
            }}
            onKeyDown={(event) => keys(event, () => submit(true))}
            onBlur={() => submit(false)}
          />
          {errorText}
        </div>
      );
    }
    case "select":
      return (
        <div className={className}>
          <SingleOptionSelect
            aria-label={label}
            className="h-8"
            options={field.options}
            required={field.required}
            value={typeof draft === "string" ? draft : null}
            defaultOpen
            onChange={(next) => {
              chose.current = true;
              commit(next, true);
            }}
            onOpenChange={(open) => {
              if (!open && !chose.current) cancel();
            }}
          />
        </div>
      );
    case "user":
    case "team": {
      const Picker = field.kind === "user" ? UserPicker : TeamPicker;
      return (
        <div className={className}>
          <Picker
            aria-label={label}
            className="h-8"
            value={isRef(draft) ? draft : null}
            noneLabel={field.required ? undefined : t("clearChoice")}
            defaultOpen
            onChange={(next) => {
              chose.current = true;
              commit(next, true);
            }}
            onOpenChange={(open) => {
              if (!open && !chose.current) cancel();
            }}
          />
        </div>
      );
    }
    case "multi_select":
    case "tags": {
      const items = Array.isArray(draft) ? draft.map(String) : [];
      return (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) cancel();
          }}
        >
          <PopoverAnchor asChild>
            <div className={className}>{anchor}</div>
          </PopoverAnchor>
          <PopoverContent
            className="w-72 p-0"
            align="start"
            aria-label={label}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.stopPropagation();
            }}
          >
            <div className="p-2">
              {field.kind === "multi_select" ? (
                <OptionChecklist
                  label={field.label}
                  options={choosableOptions(
                    field.options,
                    Array.isArray(original) ? original.map(String) : [],
                  )}
                  value={items}
                  onChange={setDraft}
                />
              ) : (
                <TagInput
                  autoFocus
                  aria-label={field.label}
                  value={items}
                  onChange={setDraft}
                  onEscape={cancel}
                />
              )}
            </div>
            <div className="flex justify-end gap-2 border-t p-2">
              <Button type="button" size="sm" variant="outline" onClick={cancel}>
                {tc("cancel")}
              </Button>
              <Button type="button" size="sm" onClick={() => commit(items, true)}>
                {t("apply")}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      );
    }
    default:
      return <div className={className}>{anchor}</div>;
  }
}
