import { normalizeFieldValue } from "@crm/shared/custom-fields";
import { validationError } from "../http/errors";
import { customKey, type CustomFieldRow } from "./fields";

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

const same = (a: unknown, b: unknown) =>
  (isEmpty(a) && isEmpty(b)) || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type CustomValuesResult = {
  /** The record's custom field values after the change (empty values removed). */
  values: Record<string, unknown>;
  /** Field keys (`custom.<key>`) whose value changed. */
  changed: string[];
};

/**
 * Validates submitted custom field values against the definitions and merges
 * them into the record's previous values. Unknown keys are rejected; archived
 * fields keep their value but cannot be changed; archived options a record
 * holds may be kept. On create, every active required field needs a value.
 * Throws 422 with errors keyed `customFields.<key>`.
 */
export function applyCustomValues(
  definitions: CustomFieldRow[],
  input: Record<string, unknown> | undefined,
  previous: Record<string, unknown>,
  mode: "create" | "update",
): CustomValuesResult {
  const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
  const errors: Record<string, string[]> = {};
  const values: Record<string, unknown> = { ...previous };
  const changed: string[] = [];
  for (const [key, raw] of Object.entries(input ?? {})) {
    const definition = byKey.get(key);
    const path = `customFields.${key}`;
    if (!definition) {
      errors[path] = ["Unknown field"];
      continue;
    }
    if (definition.isArchived) {
      if (!same(raw, previous[key])) errors[path] = [`${definition.label} is archived`];
      continue;
    }
    const result = normalizeFieldValue(definition, raw, previous[key]);
    if (!result.ok) {
      errors[path] = [result.message];
      continue;
    }
    if (same(result.value, previous[key])) continue;
    if (isEmpty(result.value)) delete values[key];
    else values[key] = result.value;
    changed.push(customKey(key));
  }
  if (mode === "create") {
    for (const definition of definitions) {
      const path = `customFields.${definition.key}`;
      if (definition.isRequired && !definition.isArchived && definition.type !== "boolean") {
        if (isEmpty(values[definition.key]) && !errors[path])
          errors[path] = [`${definition.label} is required`];
      }
    }
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  return { values, changed };
}
