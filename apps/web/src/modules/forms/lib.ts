import {
  CONTACT_CORE_TARGETS,
  CORE_TARGET_FIELD_TYPES,
  CUSTOM_TARGET_FIELD_TYPES,
  CUSTOM_TARGET_PREFIX,
  canFillTarget,
  isChoiceType,
  type FormField,
  type FormFieldInput,
  type FormFieldType,
} from "@crm/shared/api/forms";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { CUSTOM_FIELD_TYPES, type CustomFieldType } from "@crm/shared/custom-fields";
import type { FormsT } from "./messages";

/**
 * Pure helpers of the form builder: the editable draft of the questions,
 * their checks, contact targets and answer formatting.
 */

export type DraftOption = {
  /** Stable React key while editing. */
  key: string;
  /** Permanent value; missing for new options (the server derives one). */
  value?: string;
  label: string;
};

export type DraftField = {
  id: string;
  type: FormFieldType;
  label: string;
  description: string;
  required: boolean;
  options: DraftOption[];
};

let sequence = 0;
const nextKey = () => `o${++sequence}`;

/** A new question id (letters and digits; the server keeps it). */
export function newFieldId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

export function newOption(label: string, value?: string): DraftOption {
  return { key: nextKey(), value, label };
}

/** A new question of a type; choice questions start with two options. */
export function newField(type: FormFieldType, t: FormsT, label = ""): DraftField {
  return {
    id: newFieldId(),
    type,
    label,
    description: "",
    required: false,
    options: isChoiceType(type)
      ? [newOption(t("defaultOption", { number: 1 })), newOption(t("defaultOption", { number: 2 }))]
      : [],
  };
}

/** The editable copy of a form's questions (removed options are left out). */
export function draftFromForm(fields: readonly FormField[]): DraftField[] {
  return fields.map((field) => ({
    id: field.id,
    type: field.type,
    label: field.label,
    description: field.description ?? "",
    required: field.required,
    options: field.options
      .filter((option) => !option.removed)
      .map((option) => newOption(option.label, option.value)),
  }));
}

/** The draft as the API takes it. */
export function toInputs(fields: readonly DraftField[]): FormFieldInput[] {
  return fields.map((field) => ({
    id: field.id,
    type: field.type,
    label: field.label.trim(),
    description: field.description.trim() || null,
    required: field.required,
    ...(isChoiceType(field.type)
      ? {
          options: field.options.map((option) => ({
            ...(option.value ? { value: option.value } : {}),
            label: option.label.trim(),
          })),
        }
      : {}),
  }));
}

/** A question with another type: options stay between choice types, two are added otherwise. */
export function withType(field: DraftField, type: FormFieldType, t: FormsT): DraftField {
  if (!isChoiceType(type)) return { ...field, type, options: [] };
  const options = field.options.length
    ? field.options
    : [newOption(t("defaultOption", { number: 1 })), newOption(t("defaultOption", { number: 2 }))];
  return { ...field, type, options };
}

export type FieldProblems = { label?: string; options?: string; optionKeys?: string[] };

/** What keeps a question from being saved, as translated messages. */
export function fieldProblems(field: DraftField, t: FormsT): FieldProblems {
  const problems: FieldProblems = {};
  if (!field.label.trim()) problems.label = t("labelRequired");
  if (isChoiceType(field.type)) {
    const empty = field.options.filter((option) => !option.label.trim());
    const seen = new Map<string, number>();
    for (const option of field.options) {
      const label = option.label.trim().toLowerCase();
      if (label) seen.set(label, (seen.get(label) ?? 0) + 1);
    }
    const duplicates = field.options.filter(
      (option) => (seen.get(option.label.trim().toLowerCase()) ?? 0) > 1,
    );
    if (field.options.length === 0) problems.options = t("optionsRequired");
    else if (empty.length) problems.options = t("optionEmpty");
    else if (duplicates.length) problems.options = t("optionDuplicate");
    const keys = [...empty, ...duplicates].map((option) => option.key);
    if (keys.length) problems.optionKeys = keys;
  }
  return problems;
}

export const hasProblems = (problems: FieldProblems) => Boolean(problems.label || problems.options);

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length || from === to) return [...items];
  const result = [...items];
  const [item] = result.splice(from, 1);
  result.splice(to, 0, item!);
  return result;
}

// ── Contact targets ──────────────────────────────────────────────────────

export type ContactTarget = {
  key: string;
  label: string;
  custom: boolean;
  /** False when the person may not change the field, so they can't connect a question to it. */
  writable: boolean;
};

function isCustomFieldType(kind: string): kind is CustomFieldType {
  return (CUSTOM_FIELD_TYPES as readonly string[]).includes(kind);
}

/** Types of the active contact custom fields a form can fill, by key (from the field catalog). */
export function customTargetTypes(catalog: readonly FieldDescriptor[]): Map<string, CustomFieldType> {
  const types = new Map<string, CustomFieldType>();
  for (const field of catalog) {
    if (field.source !== "custom" || field.archived || !field.key.startsWith(CUSTOM_TARGET_PREFIX)) continue;
    if (!isCustomFieldType(field.kind) || !CUSTOM_TARGET_FIELD_TYPES[field.kind]) continue;
    types.set(field.key.slice(CUSTOM_TARGET_PREFIX.length), field.kind);
  }
  return types;
}

/** Every contact field a form can fill: core fields first, then custom fields. */
export function contactTargets(catalog: readonly FieldDescriptor[], t: FormsT): ContactTarget[] {
  const types = customTargetTypes(catalog);
  return [
    ...CONTACT_CORE_TARGETS.map((key) => ({
      key,
      label: t(`target_${key}`),
      custom: false,
      writable: catalog.find((field) => field.key === key)?.writable ?? true,
    })),
    ...catalog
      .filter(
        (field) =>
          types.has(field.key.slice(CUSTOM_TARGET_PREFIX.length)) &&
          field.key.startsWith(CUSTOM_TARGET_PREFIX),
      )
      .map((field) => ({ key: field.key, label: field.label, custom: true, writable: field.writable })),
  ];
}

/** Targets a question of `type` may fill. */
export function targetsFor(
  type: FormFieldType,
  targets: readonly ContactTarget[],
  types: ReadonlyMap<string, CustomFieldType>,
): ContactTarget[] {
  return targets.filter((target) => canFillTarget(type, target.key, types));
}

/** True when no contact field accepts questions of this type. */
export function canFillAnything(type: FormFieldType, types: ReadonlyMap<string, CustomFieldType>): boolean {
  if (CONTACT_CORE_TARGETS.some((target) => CORE_TARGET_FIELD_TYPES[target].includes(type))) return true;
  return [...types.values()].some((kind) => (CUSTOM_TARGET_FIELD_TYPES[kind] ?? []).includes(type));
}

/** The label of a mapping target. */
export function targetLabel(key: string, targets: readonly ContactTarget[]): string {
  return targets.find((target) => target.key === key)?.label ?? key;
}

/** The mapping without entries of questions that are gone. */
export function pruneMapping(
  mapping: Readonly<Record<string, string>>,
  fields: readonly Pick<DraftField, "id">[],
): Record<string, string> {
  const ids = new Set(fields.map((field) => field.id));
  return Object.fromEntries(Object.entries(mapping).filter(([fieldId]) => ids.has(fieldId)));
}

// ── Answers ──────────────────────────────────────────────────────────────

function optionLabel(field: Pick<FormField, "options"> | undefined, value: string): string {
  return field?.options.find((option) => option.value === value)?.label ?? value;
}

/** An answer as text: option labels, yes/no, numbers in the person's format; lists joined with ", ". */
export function answerText(
  field: Pick<FormField, "type" | "options"> | undefined,
  value: unknown,
  t: FormsT,
  formatNumber: (value: number) => string = String,
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? t("yes") : t("no");
  if (Array.isArray(value)) return value.map((item) => optionLabel(field, String(item))).join(", ");
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "string") return field && isChoiceType(field.type) ? optionLabel(field, value) : value;
  return JSON.stringify(value);
}

/** The iframe snippet for another website. */
export function embedSnippet(publicUrl: string, title: string): string {
  const url = new URL(publicUrl);
  url.searchParams.set("embed", "1");
  const escapedTitle = title.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<iframe src="${url.toString()}" title="${escapedTitle}" width="100%" height="760" style="border:0;max-width:760px" loading="lazy"></iframe>`;
}

/** The part of the public link before the address. */
export function publicBase(publicUrl: string, slug: string): string {
  return publicUrl.endsWith(slug) ? publicUrl.slice(0, publicUrl.length - slug.length) : `${publicUrl}/`;
}
