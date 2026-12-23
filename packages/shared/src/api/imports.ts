import { z } from "zod";
import { refSchema } from "./records";

/**
 * CSV import. The browser reads the file (papaparse), the person maps CSV
 * columns to fields, and the browser sends rows in batches: first to
 * `review` (validates with the current rules, writes nothing), then the
 * accepted rows to `commit`. A named source enables repeat imports. Field ids are the catalog keys:
 * core fields by name (`email`), custom fields as `custom.<key>`.
 */

/** Record types with an import adapter. */
export const IMPORT_TYPES = ["contact", "organization", "deal"] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

export function isImportType(value: unknown): value is ImportType {
  return typeof value === "string" && (IMPORT_TYPES as readonly string[]).includes(value);
}

/** File limits (enforced in the browser) and request limits (enforced by the server). */
export const IMPORT_LIMITS = {
  /** 10 MiB per CSV file. */
  fileBytes: 10 * 1024 * 1024,
  /** Data rows per file (the header row not counted). */
  rows: 10_000,
  columns: 200,
  /** Rows per review or commit request. */
  batchRows: 500,
  /** Bytes per review or commit request. */
  batchBytes: 3_000_000,
  /** Duplicate keys of earlier batches a review request may carry. */
  seenKeys: 30_000,
} as const;

/**
 * How a CSV cell is read:
 * - `text`, `email`, `phone`, `url`: the trimmed text
 * - `number`: dot as decimal separator, no thousands separators (`1234.50`)
 * - `date`: `YYYY-MM-DD`; `datetime`: ISO 8601 with an offset (`2026-03-31T18:00:00+02:00`)
 * - `boolean`: `true` or `false`
 * - `select`: an option's permanent value or its label (when no other option has that label)
 * - `multi_select`, `list`, `email_list`: a JSON array (`["one","two"]`)
 * - `user_email`: the email address of an active user
 * - `team_name`, `organization_name`, `pipeline_name`, `stage_name`: a name (not case-sensitive)
 */
export const IMPORT_FORMATS = [
  "text",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "datetime",
  "boolean",
  "select",
  "multi_select",
  "list",
  "email_list",
  "user_email",
  "team_name",
  "organization_name",
  "pipeline_name",
  "stage_name",
] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export const importFieldSchema = z
  .object({
    /** Field id: a core key or `custom.<key>`. */
    id: z.string(),
    label: z.string(),
    source: z.enum(["core", "custom"]),
    format: z.enum(IMPORT_FORMATS),
    required: z.boolean(),
    /** Options of select fields: the permanent value and the label. */
    options: z.array(z.object({ value: z.string(), label: z.string(), archived: z.boolean() })).optional(),
    /** An example cell in the expected format. */
    example: z.string(),
  })
  .meta({ id: "ImportField" });
export type ImportField = z.infer<typeof importFieldSchema>;

export const DUPLICATE_RULES = ["email", "name"] as const;
export type DuplicateRule = (typeof DUPLICATE_RULES)[number];

/** `GET /imports/{type}/fields`. */
export const importFieldsSchema = z
  .object({
    type: z.enum(IMPORT_TYPES),
    fields: z.array(importFieldSchema),
    /** At least one field of each group must be mapped (e.g. first or last name). */
    requiredGroups: z.array(z.array(z.string())),
    /** How duplicates are found: same email address, same name, or not at all (null). */
    duplicates: z.enum(DUPLICATE_RULES).nullable(),
  })
  .meta({ id: "ImportFields" });
export type ImportFields = z.infer<typeof importFieldsSchema>;

/** Static row errors shared by the API and the translated review and error CSV. */
export const REPEAT_PROBLEMS = {
  missingLink: "Import the linked record under the same source first.",
  differentOrganization: "This record already links to a different organization.",
  invalidContactIds: "Use up to 50 contact IDs separated by semicolons.",
  invalidId: "Use a permanent record ID of 1 to 200 characters.",
  repeatedId: "This record ID appears more than once in the file.",
  deletedRecord: "This record was deleted. Restore it before importing changes.",
  sameRecord: "Another row in this file updates the same record. Keep only one of them.",
  emailConflict: "Another contact has this email address.",
  nameConflict: "Another organization has this name.",
  reviewAgain: "This row changed since review. Review it again.",
  missingTitle: "Enter a title for a new deal.",
  missingOrganizationName: "Enter a name for a new organization.",
  missingContactName: "Enter a first or last name for a new contact.",
  missingStage: "Choose a stage of the new pipeline.",
};

const source = z.string().trim().min(1).max(100).optional();
const reviewToken = z.string().length(64);
/** One CSV data row: its number in the file (1 = first row after the header) and its cells by column name. */
export const importRowSchema = z.object({
  /** Required at commit for a named source. Binds the row to its reviewed target and version. */
  reviewToken: reviewToken.optional(),
  row: z.number().int().min(1).max(IMPORT_LIMITS.rows),
  values: z.record(z.string().max(500), z.string().max(100_000).nullable()),
});
export type ImportRow = z.infer<typeof importRowSchema>;

/** Check the whole file before splitting it into requests so neither copy is imported. */
export function repeatedIds(rows: readonly ImportRow[], column: string): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const row of rows) {
    const id = unguardFormula(row.values[column]?.trim() ?? "");
    if (!id) continue;
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return repeated;
}

const batchFields = {
  source,
  /** CSV column name → field id. Columns left out are ignored. */
  mapping: z.record(z.string().max(500), z.string().max(200)),
  rows: z.array(importRowSchema).min(1).max(IMPORT_LIMITS.batchRows),
};

function checkBatch(
  value: { mapping: Record<string, string>; rows: ImportRow[]; seen?: Record<string, number> },
  context: z.RefinementCtx,
) {
  if (Object.keys(value.mapping).length > IMPORT_LIMITS.columns) {
    context.addIssue({ code: "custom", path: ["mapping"], message: "Map at most 200 columns" });
  }
  const numbers = new Set<number>();
  value.rows.forEach((row, index) => {
    if (numbers.has(row.row)) {
      context.addIssue({
        code: "custom",
        path: ["rows", index, "row"],
        message: "Row numbers must be unique",
      });
    }
    numbers.add(row.row);
    if (Object.keys(row.values).length > IMPORT_LIMITS.columns) {
      context.addIssue({ code: "custom", path: ["rows", index], message: "At most 200 columns per row" });
    }
  });
  if (value.seen && Object.keys(value.seen).length > IMPORT_LIMITS.seenKeys) {
    context.addIssue({ code: "custom", path: ["seen"], message: "Too many duplicate keys" });
  }
}

/** `POST /imports/{type}/review`: validates rows, writes nothing. */
export const importReviewSchema = z
  .object({
    ...batchFields,
    /**
     * Duplicate keys of valid rows in earlier batches of the same file
     * (from `keys` of earlier review results) → their row number, so
     * duplicates within the file are found across batches.
     */
    seen: z.record(z.string().max(400), z.number().int().min(1).max(IMPORT_LIMITS.rows)).optional(),
  })
  .superRefine(checkBatch)
  .meta({ id: "ImportReview" });
export type ImportReview = z.infer<typeof importReviewSchema>;

/** Commit the reviewed rows. Named sources require a run and a review token per row. */
export const importCommitSchema = z
  .object({
    ...batchFields,
    /** The import run (`POST /imports/runs`) whose counts this batch adds to. */
    runId: z.uuid().optional(),
  })
  .superRefine(checkBatch)
  .refine((input) => !input.source || (input.runId && input.rows.every((row) => row.reviewToken)), {
    message: "Review each row and start an import before saving changes",
  })
  .meta({ id: "ImportCommit" });
export type ImportCommit = z.infer<typeof importCommitSchema>;

const rowNumber = z.number().int();
const reviewedRow = {
  row: rowNumber,
  keys: z.array(z.string()),
  reviewToken,
};

/** The outcome of one row. */
export const importRowResultSchema = z
  .discriminatedUnion("status", [
    /** Review: the row would be created. `keys` identify it for duplicate checks of later batches. */
    z.object({
      row: rowNumber,
      status: z.literal("valid"),
      keys: z.array(z.string()),
      reviewToken: reviewToken.optional(),
    }),
    z.object({
      ...reviewedRow,
      status: z.literal("update"),
      id: z.uuid(),
      changes: z.record(z.string(), z.array(z.unknown()).length(2)),
    }),
    z.object({
      row: rowNumber,
      status: z.literal("unchanged"),
      id: z.uuid(),
      keys: z.array(z.string()).optional(),
      reviewToken: reviewToken.optional(),
    }),
    z.object({ row: rowNumber, status: z.literal("updated"), id: z.uuid() }),
    /** Commit: the row was created. */
    z.object({ row: rowNumber, status: z.literal("created"), id: z.uuid() }),
    /** Skipped: an existing record (`existingId`) or an earlier row of the file (`duplicateOfRow`) matches. */
    z.object({
      row: rowNumber,
      status: z.literal("duplicate"),
      rule: z.enum(DUPLICATE_RULES),
      /** The matching email address or name. */
      value: z.string(),
      existingId: z.uuid().nullable(),
      duplicateOfRow: rowNumber.nullable(),
    }),
    /** Not imported. `fields` holds messages by field id (`_` for the whole row). */
    z.object({
      row: rowNumber,
      status: z.literal("error"),
      message: z.string(),
      fields: z.record(z.string(), z.array(z.string())),
    }),
  ])
  .meta({ id: "ImportRowResult" });
export type ImportRowResult = z.infer<typeof importRowResultSchema>;
export type ImportRowStatus = ImportRowResult["status"];

export const importResultSchema = z
  .object({
    results: z.array(importRowResultSchema),
    created: z.number().int(),
    updated: z.number().int(),
    unchanged: z.number().int(),
    duplicates: z.number().int(),
    errors: z.number().int(),
  })
  .meta({ id: "ImportResult" });
export type ImportResult = z.infer<typeof importResultSchema>;

export const IMPORT_RUN_STATUSES = ["running", "completed", "failed"] as const;
export type ImportRunStatus = (typeof IMPORT_RUN_STATUSES)[number];

/** One import of a file, for the history. Counts add up as batches are committed. */
export const importRunSchema = z
  .object({
    id: z.uuid(),
    type: z.enum(IMPORT_TYPES),
    source: z.string().nullable(),
    fileName: z.string().nullable(),
    status: z.enum(IMPORT_RUN_STATUSES),
    totalRows: z.number().int(),
    createdCount: z.number().int(),
    updatedCount: z.number().int(),
    unchangedCount: z.number().int(),
    skippedCount: z.number().int(),
    errorCount: z.number().int(),
    createdBy: refSchema.nullable(),
    createdAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: "ImportRun" });
export type ImportRun = z.infer<typeof importRunSchema>;

/** `POST /imports/runs`. */
export const importRunStartSchema = z
  .object({
    type: z.enum(IMPORT_TYPES),
    source,
    fileName: z.string().trim().max(255).nullable().optional(),
    /** Data rows in the file. */
    totalRows: z.number().int().min(0).max(IMPORT_LIMITS.rows),
    /** Rows the review rejected (they are not sent to commit). */
    errorRows: z.number().int().min(0).max(IMPORT_LIMITS.rows).optional(),
    duplicateRows: z.int().min(0).max(IMPORT_LIMITS.rows).optional(),
  })
  .refine(
    (input) => (input.errorRows ?? 0) + (input.duplicateRows ?? 0) <= input.totalRows,
    "Check the number of skipped rows.",
  )
  .meta({ id: "ImportRunStart" });
export type ImportRunStart = z.infer<typeof importRunStartSchema>;

/** `POST /imports/runs/{id}/finish`. */
export const importRunFinishSchema = z
  .object({ status: z.enum(["completed", "failed"]).default("completed") })
  .meta({ id: "ImportRunFinish" });
export type ImportRunFinish = z.infer<typeof importRunFinishSchema>;

export const importRunListSchema = z
  .object({ items: z.array(importRunSchema) })
  .meta({ id: "ImportRunList" });
export type ImportRunList = z.infer<typeof importRunListSchema>;

/** Cells starting like a spreadsheet formula get a leading apostrophe in exports. */
const FORMULA_START = /^'*(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/;

/** Guards formula text and escapes leading apostrophes in the same prefix. */
export function guardFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

/** Removes the apostrophe `guardFormula` added; other leading apostrophes stay. */
export function unguardFormula(value: string): string {
  return value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value;
}
