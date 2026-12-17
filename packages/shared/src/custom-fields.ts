import { z } from "zod";
import { hasFullYear, YEAR_MESSAGE } from "./dates";
import { CUSTOM_FIELD_ENTITIES } from "./entities";

/** Custom field types. Form questions have their own list. */
export const CUSTOM_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "currency",
  "date",
  "datetime",
  "select",
  "multi_select",
  "boolean",
  "email",
  "phone",
  "url",
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** Types whose values are option values of the definition. */
export const OPTION_FIELD_TYPES = ["select", "multi_select"] as const;
/** Types an administrator may make searchable. */
export const SEARCHABLE_FIELD_TYPES = ["text", "textarea", "email", "phone", "url"] as const;

export function hasOptions(type: string): type is "select" | "multi_select" {
  return type === "select" || type === "multi_select";
}

export function isSearchableType(type: string): boolean {
  return (SEARCHABLE_FIELD_TYPES as readonly string[]).includes(type);
}

export const OPTION_COLORS = ["gray", "blue", "green", "amber", "red", "purple"] as const;
export type OptionColor = (typeof OPTION_COLORS)[number];

/** A select option. `value` is permanent once saved: records, views and filters store it. */
export const fieldOptionSchema = z.object({
  value: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_-]+$/i, "Use letters, digits, - and _ only"),
  label: z.string().trim().min(1).max(200),
  color: z.enum(OPTION_COLORS).default("gray"),
  archived: z.boolean().default(false),
});
export type FieldOption = z.infer<typeof fieldOptionSchema>;

export const fieldValidationSchema = z
  .object({
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    maxLength: z.number().int().positive().max(100_000).optional(),
    pattern: z.string().max(500).optional(),
  })
  .strict();
export type FieldValidation = z.infer<typeof fieldValidationSchema>;

export const customFieldKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, "Start with a letter; use lowercase letters, digits and _ only");

/** A custom field definition as the API returns it. */
export const customFieldDefinitionSchema = z
  .object({
    id: z.uuid(),
    entityType: z.enum(CUSTOM_FIELD_ENTITIES),
    key: customFieldKeySchema,
    label: z.string(),
    description: z.string().nullable(),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(fieldOptionSchema),
    validation: fieldValidationSchema,
    isRequired: z.boolean(),
    isFilterable: z.boolean(),
    isSearchable: z.boolean(),
    isVisibleInTable: z.boolean(),
    isArchived: z.boolean(),
    groupId: z.uuid().nullable(),
    displayOrder: z.number().int(),
    /** Whether the current principal may change values of this field. */
    writable: z.boolean(),
  })
  .meta({ id: "CustomFieldDefinition" });
export type CustomFieldDefinition = z.infer<typeof customFieldDefinitionSchema>;

/** Stored values of a record's custom fields, keyed by field key. */
export const customFieldValuesSchema = z.record(z.string(), z.unknown());
export type CustomFieldValues = Record<string, unknown>;

export type FieldValueIssue = { key: string; message: string };

/** Needs quadratic time on long input, so check the length first. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 320;
const MAX_URL_LENGTH = 2000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date as YYYY-MM-DD (rejects 2026-02-30). */
export function isCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Validates and normalizes one value for a definition. Returns the value to
 * store (`null` clears it) or an error message. Archived options and dates
 * with a short year that the record already held may be kept (`previous`),
 * but not newly entered.
 */
export function normalizeFieldValue(
  definition: Pick<CustomFieldDefinition, "type" | "options" | "validation" | "isRequired" | "label">,
  input: unknown,
  previous?: unknown,
): { ok: true; value: unknown } | { ok: false; message: string } {
  const empty =
    input === undefined ||
    input === null ||
    (typeof input === "string" && input.trim() === "") ||
    (Array.isArray(input) && input.length === 0);
  if (empty) {
    if (definition.isRequired && definition.type !== "boolean") {
      return { ok: false, message: `${definition.label} is required` };
    }
    return { ok: true, value: definition.type === "multi_select" ? [] : null };
  }
  const { validation } = definition;
  switch (definition.type) {
    case "text":
    case "textarea":
    case "phone": {
      if (typeof input !== "string") return { ok: false, message: "Expected text" };
      const value = input.trim();
      const maxLength = validation.maxLength ?? (definition.type === "textarea" ? 10_000 : 500);
      if (value.length > maxLength) return { ok: false, message: `At most ${maxLength} characters` };
      if (validation.pattern) {
        let pattern: RegExp;
        try {
          pattern = new RegExp(validation.pattern, "u");
        } catch {
          return { ok: false, message: "The field's pattern is invalid" };
        }
        if (!pattern.test(value)) return { ok: false, message: "Does not match the expected format" };
      }
      return { ok: true, value };
    }
    case "email": {
      if (typeof input !== "string" || input.length > MAX_EMAIL_LENGTH || !EMAIL.test(input.trim())) {
        return { ok: false, message: "Enter a valid email address" };
      }
      return { ok: true, value: input.trim().toLowerCase() };
    }
    case "url": {
      if (typeof input !== "string") return { ok: false, message: "Enter a valid URL" };
      let value: string;
      try {
        const url = new URL(input.trim());
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol");
        value = url.toString();
      } catch {
        return { ok: false, message: "Enter a valid http(s) URL" };
      }
      // Encoding can make it longer, and the stored value is what lists and webhooks carry.
      if (value.length > MAX_URL_LENGTH) {
        return { ok: false, message: `At most ${MAX_URL_LENGTH} characters` };
      }
      return { ok: true, value };
    }
    case "number":
    case "currency": {
      const value = typeof input === "string" ? Number(input.trim()) : input;
      if (typeof value !== "number" || !Number.isFinite(value))
        return { ok: false, message: "Enter a number" };
      if (validation.min !== undefined && value < validation.min) {
        return { ok: false, message: `At least ${validation.min}` };
      }
      if (validation.max !== undefined && value > validation.max) {
        return { ok: false, message: `At most ${validation.max}` };
      }
      return { ok: true, value: definition.type === "currency" ? Math.round(value * 100) / 100 : value };
    }
    case "date": {
      if (typeof input !== "string" || !isCalendarDate(input)) {
        return { ok: false, message: "Enter a date as YYYY-MM-DD" };
      }
      if (!hasFullYear(input) && input !== previous) return { ok: false, message: YEAR_MESSAGE };
      return { ok: true, value: input };
    }
    case "datetime": {
      if (
        typeof input !== "string" ||
        Number.isNaN(Date.parse(input)) ||
        !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(input) ||
        // Date.parse moves an impossible day ("02-30") into the next month.
        (/^\d{4}-\d{2}-\d{2}/.test(input) && !isCalendarDate(input.slice(0, 10)))
      ) {
        return { ok: false, message: "Enter a date and time with a time zone offset" };
      }
      const value = new Date(input).toISOString();
      if (!hasFullYear(value) && value !== previous) return { ok: false, message: YEAR_MESSAGE };
      return { ok: true, value };
    }
    case "boolean": {
      if (typeof input === "boolean") return { ok: true, value: input };
      if (input === "true" || input === "false") return { ok: true, value: input === "true" };
      return { ok: false, message: "Expected true or false" };
    }
    case "select": {
      if (typeof input !== "string") return { ok: false, message: "Choose an option" };
      const option = definition.options.find((candidate) => candidate.value === input);
      if (!option) return { ok: false, message: "Choose one of the options" };
      if (option.archived && previous !== input) return { ok: false, message: `${option.label} is archived` };
      return { ok: true, value: input };
    }
    case "multi_select": {
      const values = Array.isArray(input) ? input : [input];
      const held = new Set(Array.isArray(previous) ? previous : []);
      const result: string[] = [];
      for (const item of values) {
        if (typeof item !== "string") return { ok: false, message: "Choose options" };
        const option = definition.options.find((candidate) => candidate.value === item);
        if (!option) return { ok: false, message: `Unknown option ${item}` };
        if (option.archived && !held.has(item)) return { ok: false, message: `${option.label} is archived` };
        if (!result.includes(item)) result.push(item);
      }
      return { ok: true, value: result };
    }
  }
}

/** The longest text a field of this type accepts (`validation.maxLength` overrides the default). */
export function maxTextLength(type: CustomFieldType, validation: FieldValidation = {}): number | null {
  switch (type) {
    case "text":
    case "phone":
      return validation.maxLength ?? 500;
    case "textarea":
      return validation.maxLength ?? 10_000;
    case "email":
      return MAX_EMAIL_LENGTH;
    case "url":
      return MAX_URL_LENGTH;
    default:
      return null;
  }
}

/**
 * Type changes a field may make while records hold values: all of these
 * store plain strings, so values stay valid as long as they fit the new
 * type's length limit. Other changes need a field without values.
 */
export const VALUE_PRESERVING_TYPE_CHANGES: Partial<Record<CustomFieldType, readonly CustomFieldType[]>> = {
  text: ["textarea"],
  textarea: ["text"],
  email: ["text", "textarea"],
  phone: ["text", "textarea"],
  url: ["text", "textarea"],
};

export function typeChangeKeepsValues(from: CustomFieldType, to: CustomFieldType): boolean {
  return from === to || (VALUE_PRESERVING_TYPE_CHANGES[from]?.includes(to) ?? false);
}
