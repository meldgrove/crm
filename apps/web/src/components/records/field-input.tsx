import { useEffect, useState, type ComponentProps } from "react";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { isRecordType } from "@crm/shared/entities";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import {
  customKeyOf,
  isEmptyValue,
  sameValue,
  isRef,
  isoToZonedInput,
  zonedInputToIso,
  type Ref,
} from "@/lib/records";
import { FieldValue } from "./field-value";
import { MultiOptionSelect, SingleOptionSelect } from "./option-select";
import { RecordPicker, TeamPicker, UserPicker } from "./pickers";
import { TagInput } from "./tag-input";
import { recordMessages } from "./messages";

type InputProps = Omit<ComponentProps<"input">, "value" | "onChange" | "type">;

/** Parses typed text as a number: null when empty, NaN when invalid. */
export function parseNumberInput(text: string): number | null {
  const clean = text.trim().replace(/\s/g, "");
  if (!clean) return null;
  // Accept a decimal comma when there is no other separator ("12,5").
  const normalized = /^-?\d+,\d+$/.test(clean) ? clean.replace(",", ".") : clean;
  return Number(normalized);
}

/** Validate before comparing or encoding. Non-finite numbers serialize as null.
 * DateTimeInput uses an empty string for a nonexistent time and null for a clear. */
export function inputErrorKey(kind: FieldDescriptor["kind"], value: unknown) {
  if (typeof value === "number" && !Number.isFinite(value)) return "invalidNumber";
  if (kind === "datetime" && value === "") return "invalidTime";
  return null;
}

export function customFieldErrors(
  values: Record<string, unknown>,
  fields: FieldDescriptor[],
  t: (key: "invalidNumber" | "invalidTime") => string,
) {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    if (field.source !== "custom" || field.archived) continue;
    const key = customKeyOf(field.key);
    const error = inputErrorKey(field.kind, values[key]);
    if (error) errors["customFields." + key] = t(error);
  }
  return errors;
}

/** Omit unchanged values. Preserve false, zero and explicit empty selections. */
export function customFieldPatch(values: Record<string, unknown>, initial?: Record<string, unknown>) {
  const clean = (value: unknown) => (typeof value === "string" ? value.trim() || null : (value ?? null));
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const next = clean(value);
    if (initial ? !sameValue(next, clean(initial[key])) : !isEmptyValue(next)) patch[key] = next;
  }
  return patch;
}

/** A number as text; reports a number, null (empty) or NaN (invalid) while typing. */
export function NumberInput({
  value,
  onChange,
  ...props
}: InputProps & { value: number | null | undefined; onChange: (value: number | null) => void }) {
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => {
    const parsed = parseNumberInput(text);
    // A partial number ("-", "1,") reports NaN and gets it back as the value: keep the text.
    if (!Object.is(value ?? null, parsed)) setText(value == null ? "" : String(value));
    // Only follow outside changes of the value, not every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Input
      {...props}
      type="text"
      inputMode="decimal"
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        onChange(parseNumberInput(event.target.value));
      }}
    />
  );
}

/**
 * A date and time in the person's time zone. Reports an ISO instant, null
 * (empty) or "" when the typed time does not exist there.
 */
export function DateTimeInput({
  value,
  onChange,
  ...props
}: InputProps & { value: string | null | undefined; onChange: (value: string | null) => void }) {
  const { preferences } = useMe();
  const [local, setLocal] = useState(isoToZonedInput(value, preferences.timeZone));
  useEffect(() => {
    const current = local ? zonedInputToIso(local, preferences.timeZone) : null;
    if (value !== "" && (value ?? null) !== current) setLocal(isoToZonedInput(value, preferences.timeZone));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, preferences.timeZone]);
  return (
    <Input
      {...props}
      type="datetime-local"
      value={local}
      onChange={(event) => {
        setLocal(event.target.value);
        onChange(
          event.target.value ? (zonedInputToIso(event.target.value, preferences.timeZone) ?? "") : null,
        );
      }}
    />
  );
}

export type FieldInputProps = {
  field: Pick<FieldDescriptor, "key" | "kind" | "label" | "options" | "relation" | "required">;
  value: unknown;
  onChange: (value: unknown) => void;
  id?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Id of the description or error text. */
  describedBy?: string;
  autoFocus?: boolean;
};

/**
 * The form control of a field by kind (detail pages and forms). Values use
 * the list representation: refs for users, teams and records; option values
 * for selects; ISO strings for dates.
 */
export function FieldInput({
  field,
  value,
  onChange,
  id,
  disabled,
  invalid,
  describedBy,
  autoFocus,
}: FieldInputProps) {
  const t = useT(recordMessages);
  const common = {
    id,
    disabled,
    autoFocus,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy,
  };
  const text = typeof value === "string" ? value : value == null ? "" : String(value);

  switch (field.kind) {
    case "text":
    case "phone":
    case "email":
    case "url":
      return (
        <Input
          {...common}
          type={
            field.kind === "email"
              ? "email"
              : field.kind === "url"
                ? "url"
                : field.kind === "phone"
                  ? "tel"
                  : "text"
          }
          value={text}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "textarea":
      return (
        <Textarea {...common} value={text} onChange={(event) => onChange(event.target.value)} rows={4} />
      );
    case "number":
    case "currency":
      return (
        <NumberInput
          {...common}
          value={typeof value === "number" ? value : null}
          onChange={(next) => onChange(next)}
        />
      );
    case "date":
      return (
        <Input
          {...common}
          type="date"
          value={text.slice(0, 10)}
          onChange={(event) => onChange(event.target.value || null)}
        />
      );
    case "datetime":
      return (
        <DateTimeInput {...common} value={typeof value === "string" ? value : null} onChange={onChange} />
      );
    case "boolean":
      return (
        <Checkbox
          id={id}
          disabled={disabled}
          checked={value === true}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onCheckedChange={(checked) => onChange(checked === true)}
        />
      );
    case "select":
      return (
        <SingleOptionSelect
          {...common}
          options={field.options}
          required={field.required}
          value={typeof value === "string" ? value : null}
          onChange={onChange}
        />
      );
    case "multi_select":
      return (
        <MultiOptionSelect
          id={id}
          disabled={disabled}
          aria-label={field.label}
          aria-invalid={invalid}
          options={field.options}
          value={Array.isArray(value) ? value.map(String) : []}
          onChange={onChange}
        />
      );
    case "tags":
      return (
        <TagInput
          id={id}
          disabled={disabled}
          aria-describedby={describedBy}
          value={Array.isArray(value) ? value.map(String) : []}
          onChange={onChange}
        />
      );
    case "text_list":
      return (
        <Textarea
          {...common}
          rows={3}
          placeholder={t("onePerLine")}
          value={Array.isArray(value) ? value.join("\n") : text}
          onChange={(event) =>
            onChange(
              event.target.value
                .split("\n")
                .map((line) => line.trim())
                .filter((line, index, lines) => line || index === lines.length - 1),
            )
          }
        />
      );
    case "user":
      return (
        <UserPicker
          {...common}
          value={isRef(value) ? value : null}
          noneLabel={t("clearChoice")}
          onChange={(ref: Ref | null) => onChange(ref)}
        />
      );
    case "team":
      return (
        <TeamPicker
          {...common}
          value={isRef(value) ? value : null}
          noneLabel={t("clearChoice")}
          onChange={(ref: Ref | null) => onChange(ref)}
        />
      );
    case "relation":
      return field.relation && (isRecordType(field.relation) || field.relation === "segment") ? (
        <RecordPicker
          {...common}
          entityType={field.relation}
          value={isRef(value) ? value : null}
          noneLabel={t("clearChoice")}
          onChange={(ref: Ref | null) => onChange(ref)}
        />
      ) : (
        <FieldValue field={field} value={value} />
      );
    case "actor":
      return <FieldValue field={field} value={value} />;
  }
}
