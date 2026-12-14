import { unguardFormula, type ImportField, type ImportFormat } from "@crm/shared/api/imports";
import { isCalendarDate } from "@crm/shared/custom-fields";

/**
 * Reading CSV cells by import format (pure). Cells are text; a value that
 * does not have the expected format becomes a row error with an example of
 * the format, never a guess (no local date or number formats).
 */

export type CellResult = { ok: true; value: unknown } | { ok: false; message: string };

const NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const DATETIME_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/** An example cell of each format, shown in the mapping step and in messages. */
export const FORMAT_EXAMPLES: Record<ImportFormat, string> = {
  text: "Text",
  email: "ada@example.org",
  phone: "+49 30 1234567",
  url: "https://example.org",
  number: "1234.50",
  date: "2026-03-31",
  datetime: "2026-03-31T18:00:00+02:00",
  boolean: "true",
  select: "Option",
  multi_select: '["one","two"]',
  list: '["one","two"]',
  email_list: '["ada@example.org","a.l@example.org"]',
  user_email: "jane@example.org",
  team_name: "Team name",
  organization_name: "Organization name",
  pipeline_name: "Pipeline name",
  stage_name: "Stage name",
};

/** The trimmed cell with an exporter's formula guard removed; empty cells are null. */
export function cleanCell(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const value = unguardFormula(raw.trimStart()).trim();
  return value === "" ? null : value;
}

function jsonArray(value: string): unknown[] | null {
  if (!value.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function stringArray(value: string): CellResult {
  const items = jsonArray(value);
  if (!items || items.some((item) => typeof item !== "string")) {
    return { ok: false, message: 'Use a JSON array of texts, for example ["one","two"]' };
  }
  return { ok: true, value: (items as string[]).map((item) => item.trim()).filter(Boolean) };
}

type Option = NonNullable<ImportField["options"]>[number];

/** An option by permanent value, else by label when exactly one option has it (not case-sensitive). */
export function findOption(options: readonly Option[], input: string): Option | "ambiguous" | null {
  const exact = options.find((option) => option.value === input);
  if (exact) return exact;
  const lower = input.toLowerCase();
  const byLabel = options.filter((option) => option.label.toLowerCase() === lower);
  if (byLabel.length > 1) return "ambiguous";
  return byLabel[0] ?? null;
}

function selectValue(field: Pick<ImportField, "options">, input: string): CellResult {
  const option = findOption(field.options ?? [], input);
  if (option === "ambiguous") {
    return { ok: false, message: `Several options are labeled "${input}"; use the option's value` };
  }
  if (!option) return { ok: false, message: `"${input}" is not an option` };
  return { ok: true, value: option.value };
}

/**
 * Reads one non-empty cell. Text, email, phone and URL cells are returned
 * as text: the record type's own validation checks them.
 */
export function parseCell(field: Pick<ImportField, "format" | "options">, cell: string): CellResult {
  switch (field.format) {
    case "text":
    case "email":
    case "phone":
    case "url":
    case "user_email":
    case "team_name":
    case "organization_name":
    case "pipeline_name":
    case "stage_name":
      return { ok: true, value: cell };
    case "number": {
      if (!NUMBER.test(cell) || !Number.isFinite(Number(cell))) {
        return {
          ok: false,
          message:
            "Use a number with a dot as decimal separator and no thousands separator, for example 1234.50",
        };
      }
      return { ok: true, value: Number(cell) };
    }
    case "date":
      if (!isCalendarDate(cell))
        return { ok: false, message: "Use a date as YYYY-MM-DD, for example 2026-03-31" };
      return { ok: true, value: cell };
    case "datetime": {
      // Date.parse moves an impossible day ("02-30") into the next month.
      if (
        !DATETIME_WITH_OFFSET.test(cell) ||
        Number.isNaN(Date.parse(cell)) ||
        !isCalendarDate(cell.slice(0, 10))
      ) {
        return {
          ok: false,
          message: "Use a date and time with a time zone offset, for example 2026-03-31T18:00:00+02:00",
        };
      }
      return { ok: true, value: new Date(cell).toISOString() };
    }
    case "boolean": {
      const lower = cell.toLowerCase();
      if (lower === "true") return { ok: true, value: true };
      if (lower === "false") return { ok: true, value: false };
      return { ok: false, message: "Use true or false" };
    }
    case "select":
      return selectValue(field, cell);
    case "multi_select": {
      const items = jsonArray(cell);
      if (!items || items.some((item) => typeof item !== "string")) {
        return { ok: false, message: 'Use a JSON array of options, for example ["one","two"]' };
      }
      const values: string[] = [];
      for (const item of items as string[]) {
        const result = selectValue(field, item.trim());
        if (!result.ok) return result;
        if (!values.includes(result.value as string)) values.push(result.value as string);
      }
      return { ok: true, value: values };
    }
    case "list":
      return stringArray(cell);
    case "email_list": {
      const result = stringArray(cell);
      if (!result.ok) {
        return { ok: false, message: 'Use a JSON array of email addresses, for example ["ada@example.org"]' };
      }
      return { ok: true, value: (result.value as string[]).map((email) => email.toLowerCase()) };
    }
  }
}

/** Normalized name for matching (not case-sensitive, inner spaces collapsed). */
export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}
