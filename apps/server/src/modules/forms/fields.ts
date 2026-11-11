import { randomBytes } from "node:crypto";
import type { z } from "zod";
import {
  isChoiceType,
  type FormAnswerValue,
  type FormField,
  type FormFieldType,
  type formFieldInputSchema,
} from "@crm/shared/api/forms";
import type { FormField as StoredField } from "../../db/schema";
import type { PublicFieldDescriptor, PublicFieldType, PublicFieldValues } from "../../public/fields";

/**
 * Pure rules of form questions: merging edits into the stored list (stable
 * ids, removed questions and options kept for earlier answers), the public
 * field descriptors, and answers as text.
 */

export type FieldInput = z.output<typeof formFieldInputSchema>;
export type { StoredField };

/** `text` as lowercase ASCII words joined by hyphens ("Tag der offenen Tür" → "tag-der-offenen-tur"). */
export function slugify(text: string, maxLength = 60): string {
  return text
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}

/** `base`, or `base-2`, `base-3`, … whichever `taken` does not hold. */
export function uniqueName(base: string, taken: (candidate: string) => boolean, maxLength = 80): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, maxLength - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
}

function newFieldId(taken: Set<string>): string {
  for (;;) {
    const id = randomBytes(5).toString("hex");
    if (!taken.has(id)) return id;
  }
}

export type MergeResult = { fields: StoredField[]; errors: Record<string, string[]> };

/**
 * Applies the questions a client sent to the stored list. Ids stay stable;
 * new questions and options get ids and values. Questions and options that
 * were answered and are now left out stay as `removed`, so earlier answers
 * keep their labels; unanswered ones are dropped. A question with answers
 * keeps its type. Errors are keyed `fields.<index>.<property>`.
 */
export function mergeFields(
  previous: readonly StoredField[],
  input: readonly FieldInput[],
  answered: ReadonlySet<string>,
): MergeResult {
  const errors: Record<string, string[]> = {};
  const fail = (path: string, message: string) => (errors[path] ??= []).push(message);
  const previousById = new Map(previous.map((field) => [field.id, field]));
  const taken = new Set([...previous.map((field) => field.id), ...input.flatMap((field) => field.id ?? [])]);
  const seen = new Set<string>();
  const active: StoredField[] = [];

  input.forEach((item, index) => {
    const id = item.id ?? newFieldId(taken);
    taken.add(id);
    if (seen.has(id)) {
      fail(`fields.${index}.id`, "Each question needs its own id");
      return;
    }
    seen.add(id);
    const before = previousById.get(id);
    if (before && before.type !== item.type && answered.has(id)) {
      fail(
        `fields.${index}.type`,
        "People answered this question, so its type can't change. Add a new question instead.",
      );
    }
    const field: StoredField = { id, type: item.type, label: item.label, required: item.required };
    if (item.description) field.description = item.description;
    if (isChoiceType(item.type)) {
      const previousOptions = before && isChoiceType(before.type) ? (before.options ?? []) : [];
      const options = mergeOptions(previousOptions, item.options ?? [], answered.has(id), (message) =>
        fail(`fields.${index}.options`, message),
      );
      field.options = options;
    }
    active.push(field);
  });

  const removed = previous
    .filter((field) => !seen.has(field.id) && answered.has(field.id))
    .map((field) => ({ ...field, removed: true }));
  return { fields: [...active, ...removed], errors };
}

function mergeOptions(
  previous: NonNullable<StoredField["options"]>,
  input: NonNullable<FieldInput["options"]>,
  keepRemoved: boolean,
  fail: (message: string) => void,
): NonNullable<StoredField["options"]> {
  if (input.length === 0) fail("Add at least one option");
  const values = new Set<string>();
  const labels = new Set<string>();
  const allPrevious = new Set(previous.map((option) => option.value));
  const result: NonNullable<StoredField["options"]> = [];
  for (const option of input) {
    const label = option.label.trim();
    let value = option.value;
    if (!value) {
      // Reuse the value of an earlier option with this label, so its answers keep matching.
      value =
        previous.find((candidate) => candidate.label === label && !values.has(candidate.value))?.value ??
        uniqueName(
          slugify(label, 60) || `option-${result.length + 1}`,
          (candidate) => values.has(candidate) || allPrevious.has(candidate),
          100,
        );
    }
    if (values.has(value)) fail(`The option value "${value}" is used twice`);
    if (labels.has(label.toLowerCase())) fail(`The option "${label}" is listed twice`);
    values.add(value);
    labels.add(label.toLowerCase());
    result.push({ value, label });
  }
  if (keepRemoved) {
    for (const option of previous) {
      if (!values.has(option.value)) result.push({ value: option.value, label: option.label, removed: true });
    }
  }
  return result;
}

export const activeFields = (fields: readonly StoredField[]) => fields.filter((field) => !field.removed);

/** The API representation of a stored question. */
export function presentField(field: StoredField): FormField {
  return {
    id: field.id,
    type: field.type,
    label: field.label,
    description: field.description ?? null,
    required: field.required,
    options: (field.options ?? []).map((option) => ({
      value: option.value,
      label: option.label,
      removed: option.removed === true,
    })),
  };
}

/** Questions as clients send them (copying a form). */
export function toInput(field: StoredField): FieldInput {
  return {
    id: field.id,
    type: field.type,
    label: field.label,
    description: field.description ?? null,
    required: field.required,
    options: (field.options ?? [])
      .filter((option) => !option.removed)
      .map((option) => ({ value: option.value, label: option.label })),
  };
}

const PUBLIC_TYPES: Record<FormFieldType, PublicFieldType> = {
  short_text: "text",
  long_text: "textarea",
  email: "email",
  phone: "phone",
  number: "number",
  date: "date",
  single_choice: "radio",
  multiple_choice: "checkboxes",
  dropdown: "select",
  checkbox: "checkbox",
};

/** Autocomplete tokens of questions that fill contact fields, for browsers' autofill. */
const AUTOCOMPLETE: Record<string, string> = {
  email: "email",
  firstName: "given-name",
  lastName: "family-name",
  phone: "tel",
  jobTitle: "organization-title",
};

/** The public page's fields: active questions with their active options. */
export function publicDescriptors(
  fields: readonly StoredField[],
  mapping: Readonly<Record<string, string>> = {},
): PublicFieldDescriptor[] {
  return activeFields(fields).map((field) => ({
    name: field.id,
    type: PUBLIC_TYPES[field.type],
    label: field.label,
    description: field.description,
    required: field.required,
    options: isChoiceType(field.type)
      ? (field.options ?? [])
          .filter((option) => !option.removed)
          .map(({ value, label }) => ({ value, label }))
      : undefined,
    autocomplete: mapping[field.id] ? AUTOCOMPLETE[mapping[field.id]!] : undefined,
  }));
}

/** Answers to store from parsed public values: empty answers are left out; checkboxes are yes or no. */
export function answersFrom(
  fields: readonly StoredField[],
  values: PublicFieldValues,
): Record<string, FormAnswerValue> {
  const answers: Record<string, FormAnswerValue> = {};
  for (const field of activeFields(fields)) {
    const value = values[field.id];
    if (value === null || value === undefined || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    answers[field.id] = value;
  }
  return answers;
}

export type YesNo = { yes: string; no: string };
const ENGLISH: YesNo = { yes: "Yes", no: "No" };

function optionLabel(field: StoredField | undefined, value: string): string {
  return field?.options?.find((option) => option.value === value)?.label ?? value;
}

/** An answer as text: option labels, yes/no, numbers; lists joined with "; ". */
export function answerText(field: StoredField | undefined, value: unknown, words: YesNo = ENGLISH): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? words.yes : words.no;
  if (Array.isArray(value)) return value.map((item) => optionLabel(field, String(item))).join("; ");
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return field && isChoiceType(field.type) ? optionLabel(field, value) : value;
  return JSON.stringify(value);
}

/** Answers keyed by label (repeated labels numbered), choices as labels: for webhooks. */
export function answersByLabel(
  fields: readonly StoredField[],
  answers: Readonly<Record<string, FormAnswerValue>>,
): Record<string, FormAnswerValue> {
  const result: Record<string, FormAnswerValue> = {};
  for (const field of fields) {
    if (!Object.hasOwn(answers, field.id)) continue;
    const value = answers[field.id]!;
    let key = field.label;
    for (let n = 2; Object.hasOwn(result, key); n++) key = `${field.label} (${n})`;
    result[key] = Array.isArray(value)
      ? value.map((item) => optionLabel(field, item))
      : typeof value === "string" && isChoiceType(field.type)
        ? optionLabel(field, value)
        : value;
  }
  return result;
}

/** "Label: answer" lines, for the contact's timeline entry. */
export function answersSummary(
  fields: readonly StoredField[],
  answers: Readonly<Record<string, FormAnswerValue>>,
  maxLength = 4000,
): string {
  const lines = fields
    .filter((field) => Object.hasOwn(answers, field.id))
    .map((field) => `${field.label}: ${answerText(field, answers[field.id])}`);
  const text = lines.join("\n");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
