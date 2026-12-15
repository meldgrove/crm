import { z } from "zod";
import type { Locale } from "@crm/shared/locales";
import { numberText, parseNumber, PUBLIC_NUMBER_FORMAT } from "@crm/shared/numbers";
import { publicT, type PublicT } from "./i18n";
import type { Brand } from "./layout";
import { HONEYPOT_FIELD } from "./intake";

/**
 * Fields of public forms:
 * accessible rendering with `<PublicFields>` and server-side parsing with
 * `parsePublicFields`. Field names starting with "_" are reserved (captcha,
 * honeypot).
 */
export const PUBLIC_FIELD_TYPES = [
  "text",
  "textarea",
  "email",
  "phone",
  "number",
  "date",
  "select",
  "radio",
  "checkboxes",
  "checkbox",
  "consent",
] as const;
export type PublicFieldType = (typeof PUBLIC_FIELD_TYPES)[number];

export type PublicFieldOption = { value: string; label: string };

export type PublicFieldDescriptor = {
  name: string;
  type: PublicFieldType;
  label: string;
  /** Help text below the label, linked with aria-describedby. */
  description?: string;
  required: boolean;
  /** Choices of select, radio and checkboxes. */
  options?: PublicFieldOption[];
  /** Overrides the default length limit of text fields. */
  maxLength?: number;
  /** Range of number fields. */
  min?: number;
  max?: number;
  /** An autocomplete token such as "given-name"; email and phone fields have one by default. */
  autocomplete?: string;
};

/**
 * Parsed value per type: text, textarea, email, phone, date, select, radio →
 * trimmed string or null; number → number or null; checkboxes → string[];
 * checkbox, consent → boolean.
 */
export type PublicFieldValue = string | number | boolean | string[] | null;
export type PublicFieldValues = Record<string, PublicFieldValue>;

/** A parsed form body as Hono returns it from `c.req.parseBody({ all: true })`. */
export type PublicFormBody = Record<string, string | File | (string | File)[]>;

export type ParsedPublicFields = {
  values: PublicFieldValues;
  /** A localized message per invalid field name. Empty when everything is valid. */
  errors: Record<string, string>;
  /** What was submitted, as typed: pass it as `values` to re-render the form after a failed submit. */
  submitted: PublicFieldValues;
};

const DEFAULT_MAX_LENGTH: Record<PublicFieldType, number> = {
  text: 500,
  textarea: 10_000,
  email: 320,
  phone: 50,
  number: 50,
  date: 10,
  select: 500,
  radio: 500,
  checkboxes: 500,
  checkbox: 10,
  consent: 10,
};

const emailSchema = z.email();
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const LINE_BREAKS = /[\r\n\t]+/g;
/** One sign before three digits, the last one a zero that a decimal number does not need. */
const TWO_READINGS = /^[-−]?[1-9]\d{0,2}[.,]\d{2}0$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PHONE = /^\+?[0-9 ()./-]+$/;

function readAll(input: FormData | URLSearchParams | PublicFormBody, name: string): string[] {
  if (input instanceof FormData || input instanceof URLSearchParams) {
    return input.getAll(name).filter((value): value is string => typeof value === "string");
  }
  const value = input[name];
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string");
}

function isChecked(values: string[]): boolean {
  return values.some((value) => value !== "" && !["false", "0", "off", "no"].includes(value.toLowerCase()));
}

function isValidDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function maxLengthOf(field: PublicFieldDescriptor): number {
  return field.maxLength ?? DEFAULT_MAX_LENGTH[field.type];
}

function parseField(
  field: PublicFieldDescriptor,
  raw: string[],
  locale: Locale,
  t: PublicT,
): { value: PublicFieldValue; submitted: PublicFieldValue; error?: string } {
  const options = field.options ?? [];
  const optionValues = new Set(options.map((option) => option.value));
  const maxLength = maxLengthOf(field);

  if (field.type === "checkbox" || field.type === "consent") {
    const checked = isChecked(raw);
    const error =
      field.required && !checked ? t(field.type === "consent" ? "errorConsent" : "errorRequired") : undefined;
    return { value: checked, submitted: checked, error };
  }

  if (field.type === "checkboxes") {
    const chosen = [...new Set(raw.map((value) => value.trim()).filter(Boolean))];
    if (chosen.some((value) => !optionValues.has(value))) {
      return {
        value: [],
        submitted: chosen.filter((value) => optionValues.has(value)),
        error: t("errorOption"),
      };
    }
    const error = field.required && chosen.length === 0 ? t("errorRequired") : undefined;
    return { value: chosen, submitted: chosen, error };
  }

  const multiline = field.type === "textarea";
  const text = (raw[0] ?? "")
    .replace(CONTROL, "")
    .replace(multiline ? /\r\n?/g : LINE_BREAKS, multiline ? "\n" : " ")
    .trim();
  if (text === "") {
    return { value: null, submitted: "", error: field.required ? t("errorRequired") : undefined };
  }
  if (text.length > maxLength) {
    return { value: null, submitted: text, error: t("errorTooLong", { max: maxLength }) };
  }

  switch (field.type) {
    case "email":
      return emailSchema.safeParse(text).success
        ? { value: text, submitted: text }
        : { value: null, submitted: text, error: t("errorEmail") };
    case "phone": {
      const digits = text.replace(/\D/g, "").length;
      const valid = PHONE.test(text) && text.lastIndexOf("+") <= 0 && digits >= 3 && digits <= 20;
      return valid
        ? { value: text, submitted: text }
        : { value: null, submitted: text, error: t("errorPhone") };
    }
    case "number": {
      const format = PUBLIC_NUMBER_FORMAT[locale];
      const number = parseNumber(text, format);
      // Beyond 15 digits a number would not be stored as it was typed.
      if (number === null || Number.isNaN(number) || Math.abs(number) >= 1e15) {
        return { value: null, submitted: text, error: t("errorNumber") };
      }
      // "1.500" on an English page: 1.5 as it is written there, 1500 to many. The page can't show how
      // it reads a number, so it asks; the shorter way to write it is clear.
      if (TWO_READINGS.test(text) && Math.abs(number) < 1000) {
        const large = numberText(Math.round(number * 1000), format);
        return {
          value: null,
          submitted: text,
          error: t("errorNumberUnclear", { large, small: numberText(number, format) }),
        };
      }
      if (field.min !== undefined && number < field.min) {
        const min = numberText(field.min, format);
        return { value: null, submitted: text, error: t("errorNumberMin", { min }) };
      }
      if (field.max !== undefined && number > field.max) {
        const max = numberText(field.max, format);
        return { value: null, submitted: text, error: t("errorNumberMax", { max }) };
      }
      return { value: number, submitted: text };
    }
    case "date":
      return isValidDate(text)
        ? { value: text, submitted: text }
        : { value: null, submitted: text, error: t("errorDate") };
    case "select":
    case "radio":
      return optionValues.has(text)
        ? { value: text, submitted: text }
        : { value: null, submitted: "", error: t("errorOption") };
    default:
      return { value: text, submitted: text };
  }
}

/**
 * Reads and validates the descriptors' values from a form body: required
 * fields, email and phone format, numbers as the page language writes them,
 * number ranges, dates, option membership, length limits and checked consent.
 * Unknown names in the body are ignored.
 */
export function parsePublicFields(
  descriptors: readonly PublicFieldDescriptor[],
  input: FormData | URLSearchParams | PublicFormBody,
  locale: Locale = "en",
): ParsedPublicFields {
  const t = publicT(locale);
  const values: PublicFieldValues = {};
  const submitted: PublicFieldValues = {};
  const errors: Record<string, string> = {};
  for (const field of descriptors) {
    const result = parseField(field, readAll(input, field.name), locale, t);
    values[field.name] = result.value;
    submitted[field.name] = result.submitted;
    if (result.error) errors[field.name] = result.error;
  }
  return { values, errors, submitted };
}

/** The element id of a field's input (the first option for groups). */
export function publicFieldId(name: string, idPrefix = ""): string {
  return `${idPrefix}f-${name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function RequiredMark(props: { required: boolean }) {
  return props.required ? (
    <span class="required" aria-hidden="true">
      {" *"}
    </span>
  ) : null;
}

function textOf(value: PublicFieldValue | undefined): string {
  if (value === null || value === undefined || typeof value === "boolean") return "";
  return Array.isArray(value) ? (value[0] ?? "") : String(value);
}

function isOn(value: PublicFieldValue | undefined): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return isChecked([value]);
  return false;
}

// Numbers use a text field: a number field of the browser turns "1.500" into 1.5
// and changes while scrolling.
const INPUT_TYPES: Partial<Record<PublicFieldType, string>> = {
  text: "text",
  email: "email",
  phone: "tel",
  date: "date",
};
const AUTOCOMPLETE: Partial<Record<PublicFieldType, string>> = { email: "email", phone: "tel" };

/** One accessible form field: label, hint, input and inline error. */
export function PublicField(props: {
  field: PublicFieldDescriptor;
  locale: Locale;
  value?: PublicFieldValue;
  error?: string;
  idPrefix?: string;
}) {
  const { field, error } = props;
  const t = publicT(props.locale);
  const id = publicFieldId(field.name, props.idPrefix);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [field.description ? hintId : null, error ? errorId : null].filter(Boolean).join(" ");
  const hint = field.description ? (
    <p class="hint" id={hintId}>
      {field.description}
    </p>
  ) : null;
  const errorText = error ? (
    <p class="error" id={errorId}>
      {error}
    </p>
  ) : null;
  const invalid = error ? "true" : undefined;
  const options = field.options ?? [];
  const className = `field${error ? " has-error" : ""}`;

  if (field.type === "radio" || field.type === "checkboxes") {
    const chosen = new Set(
      Array.isArray(props.value) ? props.value : textOf(props.value) ? [textOf(props.value)] : [],
    );
    const type = field.type === "radio" ? "radio" : "checkbox";
    return (
      <fieldset class={className} aria-describedby={describedBy || undefined}>
        <legend>
          {field.label}
          <RequiredMark required={field.required} />
        </legend>
        {hint}
        {options.map((option, index) => (
          <label class="choice" for={`${id}-${index}`}>
            <input
              type={type}
              id={`${id}-${index}`}
              name={field.name}
              value={option.value}
              checked={chosen.has(option.value)}
              required={type === "radio" && field.required}
              aria-invalid={invalid}
            />
            <span>{option.label}</span>
          </label>
        ))}
        {errorText}
      </fieldset>
    );
  }

  if (field.type === "checkbox" || field.type === "consent") {
    return (
      <div class={className}>
        <label class="choice" for={id}>
          <input
            type="checkbox"
            id={id}
            name={field.name}
            value="yes"
            checked={isOn(props.value)}
            required={field.required}
            aria-invalid={invalid}
            aria-describedby={describedBy || undefined}
          />
          <span>
            {field.label}
            <RequiredMark required={field.required} />
          </span>
        </label>
        {hint}
        {errorText}
      </div>
    );
  }

  const label = (
    <label for={id}>
      {field.label}
      <RequiredMark required={field.required} />
    </label>
  );

  if (field.type === "textarea") {
    return (
      <div class={className}>
        {label}
        {hint}
        <textarea
          id={id}
          name={field.name}
          rows={5}
          maxlength={maxLengthOf(field)}
          required={field.required}
          aria-invalid={invalid}
          aria-describedby={describedBy || undefined}
          autocomplete={field.autocomplete}
        >
          {textOf(props.value)}
        </textarea>
        {errorText}
      </div>
    );
  }

  if (field.type === "select") {
    const selected = textOf(props.value);
    return (
      <div class={className}>
        {label}
        {hint}
        <select
          id={id}
          name={field.name}
          required={field.required}
          aria-invalid={invalid}
          aria-describedby={describedBy || undefined}
          autocomplete={field.autocomplete}
        >
          <option value="">{t("selectPlaceholder")}</option>
          {options.map((option) => (
            <option value={option.value} selected={option.value === selected}>
              {option.label}
            </option>
          ))}
        </select>
        {errorText}
      </div>
    );
  }

  return (
    <div class={className}>
      {label}
      {hint}
      <input
        type={INPUT_TYPES[field.type] ?? "text"}
        id={id}
        name={field.name}
        value={
          typeof props.value === "number"
            ? numberText(props.value, PUBLIC_NUMBER_FORMAT[props.locale])
            : textOf(props.value)
        }
        required={field.required}
        maxlength={field.type === "date" ? undefined : maxLengthOf(field)}
        inputmode={field.type === "number" ? "decimal" : undefined}
        autocomplete={field.autocomplete ?? AUTOCOMPLETE[field.type]}
        aria-invalid={invalid}
        aria-describedby={describedBy || undefined}
      />
      {errorText}
    </div>
  );
}

/** Every field of a form, in order. Pass `submitted` (or stored answers) as `values`. */
export function PublicFields(props: {
  fields: readonly PublicFieldDescriptor[];
  locale: Locale;
  values?: Record<string, PublicFieldValue | undefined>;
  errors?: Record<string, string>;
  /** Prefix of element ids when a page has more than one form. */
  idPrefix?: string;
}) {
  return (
    <>
      {props.fields.map((field) => (
        <PublicField
          field={field}
          locale={props.locale}
          value={props.values?.[field.name]}
          error={props.errors?.[field.name]}
          idPrefix={props.idPrefix}
        />
      ))}
    </>
  );
}

/**
 * The list of problems above a form after a failed submit, linking to each
 * field. `errors` may hold keys that are not fields (e.g. the captcha); they
 * are listed without a link.
 */
export function FormErrorSummary(props: {
  locale: Locale;
  errors: Record<string, string>;
  fields: readonly PublicFieldDescriptor[];
  idPrefix?: string;
}) {
  const t = publicT(props.locale);
  const entries = Object.entries(props.errors);
  if (entries.length === 0) return null;
  const byName = new Map(props.fields.map((field) => [field.name, field]));
  return (
    <div class="alert" role="alert" id={`${props.idPrefix ?? ""}form-errors`}>
      <p>
        <strong>{t("formErrors")}</strong>
      </p>
      <ul>
        {entries.map(([name, message]) => {
          const field = byName.get(name);
          return (
            <li>
              {field ? (
                <a href={`#${publicFieldId(name, props.idPrefix)}`}>{`${field.label}: ${message}`}</a>
              ) : (
                message
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** "Fields marked with * are required." */
export function RequiredHint(props: { locale: Locale }) {
  return <p class="hint">{publicT(props.locale)("requiredHint")}</p>;
}

/** A short privacy notice below a form, linking the privacy policy when one is set. */
export function PrivacyNotice(props: { locale: Locale; brand: Brand; text?: string }) {
  const t = publicT(props.locale);
  return (
    <p class="hint privacy-notice">
      {props.text ?? t("privacyNotice")}
      {props.brand.privacyPolicyUrl ? (
        <>
          {" "}
          <a href={props.brand.privacyPolicyUrl}>{t("privacyNoticeLink")}</a>
        </>
      ) : null}
    </p>
  );
}

/**
 * A field people never see and bots tend to fill. `publicIntakeGuard` rejects
 * submissions that fill it. Place it inside every public form.
 */
export function HoneypotField(props: { locale: Locale }) {
  const id = publicFieldId(HONEYPOT_FIELD);
  return (
    <div class="hp" aria-hidden="true">
      <label for={id}>{publicT(props.locale)("honeypotLabel")}</label>
      <input type="text" id={id} name={HONEYPOT_FIELD} value="" tabindex={-1} autocomplete="off" />
    </div>
  );
}
