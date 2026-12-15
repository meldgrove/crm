import { useEffect, useState, type ComponentProps } from "react";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { hasFullYear } from "@crm/shared/dates";
import { isRecordType } from "@crm/shared/entities";
import { numberText, parseNumber, understoodNumber } from "@crm/shared/numbers";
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

/**
 * What date inputs report while a part of the date is missing. The browser
 * then hands over an empty value, which must not count as "cleared". It is no
 * date, so the server refuses it too.
 */
export const UNFINISHED_DATE = "unfinished";

/** The value of a date input: ISO text, "" when empty, or `UNFINISHED_DATE`. */
export function dateInputValue(input: HTMLInputElement): string {
  return input.validity.badInput ? UNFINISHED_DATE : input.value;
}

/** What is wrong with an entered date: a part is missing, or the year has two digits ("0026"). */
export function dateErrorKey(value: unknown) {
  if (value === UNFINISHED_DATE) return "unfinishedDate";
  return typeof value === "string" && value && !hasFullYear(value) ? "shortYear" : null;
}

/** Messages for the changed dates of a form. A wrong date saved earlier does not block other fields. */
export function dateErrors<K extends string>(
  values: Record<K, string>,
  initial: Record<K, string> | undefined,
  keys: readonly K[],
  t: (key: "unfinishedDate" | "shortYear") => string,
): Partial<Record<K, string>> {
  const errors: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const error = values[key] === initial?.[key] ? null : dateErrorKey(values[key]);
    if (error) errors[key] = t(error);
  }
  return errors;
}

/** Validate before comparing or encoding. Non-finite numbers serialize as null.
 * DateTimeInput uses an empty string for a nonexistent time and null for a clear. */
export function inputErrorKey(kind: FieldDescriptor["kind"], value: unknown) {
  if (typeof value === "number" && !Number.isFinite(value)) return "invalidNumber";
  if (kind === "datetime" && value === "") return "invalidTime";
  return kind === "date" || kind === "datetime" ? dateErrorKey(value) : null;
}

export function customFieldErrors(
  values: Record<string, unknown>,
  fields: FieldDescriptor[],
  t: (key: NonNullable<ReturnType<typeof inputErrorKey>>) => string,
  initial?: Record<string, unknown>,
) {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    if (field.source !== "custom" || field.archived) continue;
    const key = customKeyOf(field.key);
    const error = initial && values[key] === initial[key] ? null : inputErrorKey(field.kind, values[key]);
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

/**
 * A number as text in the person's number format; reports a number, null
 * (empty) or NaN (invalid or unclear) while typing. It shows the number it
 * understood below the input, unless the text is a usual way to write it.
 */
export function NumberInput({
  value,
  onChange,
  ...props
}: InputProps & { value: number | null | undefined; onChange: (value: number | null) => void }) {
  const t = useT(recordMessages);
  const { numberFormat } = useMe().preferences;
  const [text, setText] = useState(numberText(value, numberFormat));
  const parsed = parseNumber(text, numberFormat);
  useEffect(() => {
    // A partial number ("-") reports NaN and gets it back as the value: keep the text.
    if (!Object.is(value ?? null, parsed)) setText(numberText(value, numberFormat));
    // Only follow outside changes of the value, not every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const understood = understoodNumber(text, numberFormat);
  return (
    <>
      <Input
        inputMode="decimal"
        {...props}
        type="text"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onChange(parseNumber(event.target.value, numberFormat));
        }}
      />
      {understood ? (
        <p role="status" className="text-muted-foreground text-xs">
          {t("readAs", { value: understood })}
        </p>
      ) : null}
    </>
  );
}

/**
 * A browser date (or date and time) field. Reports ISO text, "" when it is
 * empty, and `UNFINISHED_DATE` while a part is missing.
 */
export function DateInput({
  type = "date",
  value,
  onChange,
  onBlur,
  onKeyDown,
  ...props
}: InputProps & { type?: "date" | "datetime-local"; value: string; onChange: (value: string) => void }) {
  // The browser sends no change event for a date that was begun in an empty
  // field: look after every key and on leaving the field.
  const checkUnfinished = (input: HTMLInputElement) => {
    const next = dateInputValue(input);
    if (next !== value && (next === UNFINISHED_DATE || value === UNFINISHED_DATE)) onChange(next);
  };
  return (
    <Input
      {...props}
      type={type}
      value={value === UNFINISHED_DATE ? "" : value}
      onChange={(event) => onChange(dateInputValue(event.currentTarget))}
      onKeyUp={(event) => checkUnfinished(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "Enter") checkUnfinished(event.currentTarget);
        onKeyDown?.(event);
      }}
      onBlur={(event) => {
        checkUnfinished(event.currentTarget);
        onBlur?.(event);
      }}
    />
  );
}

/**
 * A date and time in the person's time zone. Reports an ISO instant, null
 * (empty), "" when the typed time does not exist there, or a text that
 * `dateErrorKey` refuses (unfinished, short year).
 */
export function DateTimeInput({
  value,
  onChange,
  ...props
}: InputProps & { value: string | null | undefined; onChange: (value: string | null) => void }) {
  const { preferences } = useMe();
  const [local, setLocal] = useState(isoToZonedInput(value, preferences.timeZone));
  const read = (text: string) => {
    if (dateErrorKey(text)) return text;
    return text ? (zonedInputToIso(text, preferences.timeZone) ?? "") : null;
  };
  useEffect(() => {
    // Only follow outside changes: an invalid text comes back as the value.
    if (value !== "" && (value ?? null) !== read(local))
      setLocal(isoToZonedInput(value, preferences.timeZone));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, preferences.timeZone]);
  return (
    <DateInput
      {...props}
      type="datetime-local"
      value={local}
      onChange={(text) => {
        setLocal(text);
        onChange(read(text));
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
        <DateInput
          {...common}
          value={text === UNFINISHED_DATE ? text : text.slice(0, 10)}
          onChange={(next) => onChange(next || null)}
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
