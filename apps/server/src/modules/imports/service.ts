import { moduleEnabled } from "../../core/modules";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { REPEAT_PROBLEMS, repeatedIds } from "@crm/shared/api/imports";
import type { FieldKind } from "@crm/shared/api/records";
import type {
  ImportCommit,
  ImportField,
  ImportFields,
  ImportFormat,
  ImportResult,
  ImportReview,
  ImportRow,
  ImportRowResult,
  ImportRun,
  ImportRunFinish,
  ImportRunStart,
} from "@crm/shared/api/imports";
import type { Db, DbOrTx, Tx } from "../../db/client";
import { importReceipts, importRuns, organizations, teams, users } from "../../db/schema";
import type { UserPrincipal } from "../../auth/principal";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { getSetting } from "../../core/settings";
import { visibleWhere } from "../../access/records";
import { AppError, conflict, notFound, validationError } from "../../http/errors";
import { logger } from "../../logger";
import { loadFieldSet, type ResolvedField } from "../../records/fields";
import { recordType } from "../../records/registry";
import { param } from "../../records/sql";
import type { DuplicateKey, FieldErrors, ImportAdapter, RowValues } from "./adapter";
import { cleanCell, FORMAT_EXAMPLES, nameKey, parseCell } from "./formats";
import { importAdapter } from "./registry";
import { fingerprint, repeatRow } from "./repeat";

/**
 * CSV import: the field list, review (validates rows with the current rules
 * and writes nothing) and commit (creates records and optionally
 * updates them by source ID), plus the import history. Administrators only.
 *
 * Review and commit run the same steps: read the cells, resolve
 * references, validate with the type's write schema, look for duplicates,
 * then write the record through the type's service in a savepoint of one
 * transaction per batch, so one failing row does not undo the others.
 * Review rolls the whole transaction back, so what it reports is exactly
 * what commit would do with the same data.
 */

// ── Fields ───────────────────────────────────────────────────────────────

const KIND_FORMATS: Partial<Record<FieldKind, ImportFormat>> = {
  text: "text",
  textarea: "text",
  email: "email",
  phone: "phone",
  url: "url",
  number: "number",
  currency: "number",
  date: "date",
  datetime: "datetime",
  boolean: "boolean",
  select: "select",
  multi_select: "multi_select",
  tags: "list",
  text_list: "email_list",
  user: "user_email",
  team: "team_name",
};

function defaultFormat(field: ResolvedField): ImportFormat | null {
  if (field.kind === "relation") return field.relation === "organization" ? "organization_name" : null;
  return KIND_FORMATS[field.kind] ?? null;
}

function exampleOf(format: ImportFormat, field: ResolvedField): string {
  if (format === "select" || format === "multi_select") {
    const option = field.options?.find((candidate) => !candidate.archived);
    if (option) return format === "select" ? option.label : JSON.stringify([option.label]);
  }
  return FORMAT_EXAMPLES[format];
}

/** The fields a CSV column can be mapped to: core input fields, then active custom fields. */
async function loadFieldSpecs(db: DbOrTx, adapter: ImportAdapter, repeat: boolean): Promise<ImportFields> {
  const currency = await getSetting(db, "defaultCurrency");
  const set = await loadFieldSet(db, recordType(adapter.type), currency);
  const specs: ImportField[] = [];
  for (const field of set.fields) {
    if (field.archived || !field.input) continue;
    const override = field.source === "core" ? adapter.formatOf?.(field) : undefined;
    const format = override === undefined ? defaultFormat(field) : override;
    if (!format) continue;
    const required =
      field.source === "core"
        ? field.required || (adapter.isRequired?.(field) ?? false)
        : field.required && field.kind !== "boolean";
    specs.push({
      id: field.key,
      label: field.label,
      source: field.source,
      format,
      required,
      ...(format === "select" || format === "multi_select"
        ? {
            options: (field.options ?? []).map((option) => ({
              value: option.value,
              label: option.label,
              archived: option.archived,
            })),
          }
        : {}),
      example: exampleOf(format, field),
    });
  }
  if (repeat) {
    const idField = (id: string, label: string, required = false): ImportField => ({
      id,
      label,
      required,
      source: "core",
      format: "text",
      example: "001",
    });
    const ids = [idField("externalId", "Record ID", true)];
    if (adapter.type === "organization") ids.push(idField("parentExternalId", "Parent organization ID"));
    else ids.push(idField("organizationExternalId", "Organization ID"));
    if (adapter.type === "deal") ids.push(idField("contactExternalIds", "Contact IDs"));
    // The row's create or patch schema decides which other fields are required.
    return {
      type: adapter.type,
      fields: [
        ...ids,
        ...specs.filter((f) => f.format !== "organization_name").map((f) => ({ ...f, required: false })),
      ],
      requiredGroups: [],
      duplicates: adapter.duplicates,
    };
  }
  return {
    type: adapter.type,
    fields: specs,
    requiredGroups: adapter.requiredGroups,
    duplicates: adapter.duplicates,
  };
}

/** `GET /imports/{type}/fields`. */
export async function importFields(ctx: ServiceContext, type: string, repeat = false): Promise<ImportFields> {
  requireAdmin(ctx);
  const adapter = importAdapter(type);
  return loadFieldSpecs(ctx.db, adapter, repeat);
}

// ── Mapping ──────────────────────────────────────────────────────────────

type Column = { column: string; field: ImportField };

/** Checks the mapping: known fields, each at most once, required fields present. */
function planColumns(
  { fields: specs, requiredGroups }: ImportFields,
  mapping: Record<string, string>,
): Column[] {
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const problems: string[] = [];
  const columns: Column[] = [];
  const used = new Set<string>();
  for (const [column, fieldId] of Object.entries(mapping)) {
    const field = byId.get(fieldId);
    if (!field) {
      problems.push(`Unknown field ${fieldId}`);
      continue;
    }
    if (used.has(fieldId)) {
      problems.push(`Two columns are mapped to ${field.label}`);
      continue;
    }
    used.add(fieldId);
    columns.push({ column, field });
  }
  for (const spec of specs) {
    if (spec.required && !used.has(spec.id)) problems.push(`Map a column to ${spec.label}`);
  }
  for (const group of requiredGroups) {
    if (!group.some((id) => used.has(id))) {
      const labels = group.map((id) => byId.get(id)?.label ?? id);
      problems.push(`Map a column to ${labels.join(" or ")}`);
    }
  }
  if (problems.length > 0) throw validationError({ mapping: problems }, problems[0]);
  return columns;
}

// ── Reading rows ─────────────────────────────────────────────────────────

type ReadRow = { row: ImportRow; values: RowValues; errors: FieldErrors };

const REFERENCE_FORMATS = ["user_email", "team_name", "organization_name"] as const;
type ReferenceFormat = (typeof REFERENCE_FORMATS)[number];

function isReference(format: ImportFormat): format is ReferenceFormat {
  return (REFERENCE_FORMATS as readonly string[]).includes(format);
}

function addError(errors: FieldErrors, fieldId: string, message: string) {
  (errors[fieldId] ??= []).push(message);
}

function readRow(columns: Column[], row: ImportRow): ReadRow {
  const values: RowValues = new Map();
  const errors: FieldErrors = {};
  for (const { column, field } of columns) {
    const cell = cleanCell(row.values[column]);
    if (cell === null) continue;
    const result = parseCell(field, cell);
    if (result.ok) values.set(field.id, result.value);
    else addError(errors, field.id, result.message);
  }
  return { row, values, errors };
}

/** Name → ids of the matching records (several ids: ambiguous). */
type Lookup = Map<string, string[]>;

async function lookupReferences(
  ctx: ServiceContext,
  db: DbOrTx,
  wanted: Record<ReferenceFormat, Set<string>>,
): Promise<Record<ReferenceFormat, Lookup>> {
  const result: Record<ReferenceFormat, Lookup> = {
    user_email: new Map(),
    team_name: new Map(),
    organization_name: new Map(),
  };
  const add = (lookup: Lookup, key: string, id: string) => lookup.set(key, [...(lookup.get(key) ?? []), id]);
  if (wanted.user_email.size > 0) {
    const rows = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.isActive, true),
          sql`lower(${users.email}) = any(${param.textArray([...wanted.user_email])})`,
        ),
      );
    for (const row of rows) add(result.user_email, row.email.toLowerCase(), row.id);
  }
  if (wanted.team_name.size > 0) {
    const rows = await db
      .select({ id: teams.id, name: teams.name })
      .from(teams)
      .where(
        and(
          sql`${teams.archivedAt} is null`,
          sql`lower(regexp_replace(btrim(${teams.name}), '\\s+', ' ', 'g')) = any(${param.textArray([...wanted.team_name])})`,
        ),
      );
    for (const row of rows) add(result.team_name, nameKey(row.name), row.id);
  }
  if (wanted.organization_name.size > 0) {
    const rows = await db
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(
        and(
          visibleWhere(ctx, "organization", "read"),
          sql`lower(regexp_replace(btrim(${organizations.name}), '\\s+', ' ', 'g')) = any(${param.textArray([...wanted.organization_name])})`,
        ),
      );
    for (const row of rows) add(result.organization_name, nameKey(row.name), row.id);
  }
  return result;
}

const REFERENCE_MESSAGES: Record<ReferenceFormat, { none: string; several: string }> = {
  user_email: {
    none: "No active user has the email {value}",
    several: "Several users have the email {value}",
  },
  team_name: { none: "No team is named {value}", several: "Several teams are named {value}" },
  organization_name: {
    none: "No organization is named {value}",
    several: "Several organizations are named {value}",
  },
};

const keyOfReference = (format: ReferenceFormat, value: string) =>
  format === "user_email" ? value.trim().toLowerCase() : nameKey(value);

/** Replaces user emails and team and organization names by ids (one query per kind for the batch). */
async function resolveReferences(ctx: ServiceContext, db: DbOrTx, columns: Column[], rows: ReadRow[]) {
  const references = columns.filter((column) => isReference(column.field.format));
  if (references.length === 0) return;
  const wanted: Record<ReferenceFormat, Set<string>> = {
    user_email: new Set(),
    team_name: new Set(),
    organization_name: new Set(),
  };
  for (const read of rows) {
    for (const { field } of references) {
      const value = read.values.get(field.id);
      const format = field.format as ReferenceFormat;
      if (typeof value === "string") wanted[format].add(keyOfReference(format, value));
    }
  }
  const lookups = await lookupReferences(ctx, db, wanted);
  for (const read of rows) {
    for (const { field } of references) {
      const value = read.values.get(field.id);
      if (typeof value !== "string") continue;
      const format = field.format as ReferenceFormat;
      const ids = lookups[format].get(keyOfReference(format, value)) ?? [];
      if (ids.length === 1) {
        read.values.set(field.id, ids[0]);
        continue;
      }
      read.values.delete(field.id);
      const template =
        ids.length === 0 ? REFERENCE_MESSAGES[format].none : REFERENCE_MESSAGES[format].several;
      addError(read.errors, field.id, template.replace("{value}", value));
    }
  }
}

// ── Validation errors ────────────────────────────────────────────────────

/** The field id of an error path: `customFields.<key>` → `custom.<key>`. */
function fieldIdOf(adapter: ImportAdapter, path: string): string {
  if (path.startsWith("customFields.")) return `custom.${path.slice("customFields.".length)}`;
  return adapter.fieldOfPath?.(path) ?? path;
}

function zodErrors(adapter: ImportAdapter, error: z.ZodError): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    const [first, second] = issue.path.map(String);
    const path = first === "customFields" && second ? `customFields.${second}` : (first ?? "_");
    addError(errors, fieldIdOf(adapter, path), issue.message);
  }
  return errors;
}

/** Adds messages for fields that have none yet (a cell that could not be read keeps its own message). */
function mergeErrors(target: FieldErrors, source: FieldErrors) {
  for (const [field, messages] of Object.entries(source)) target[field] ??= messages;
}

function errorResult(row: number, message: string, fields: FieldErrors): ImportRowResult {
  return { row, status: "error", message, fields };
}

function firstMessage(fields: FieldErrors): string {
  return Object.values(fields)[0]?.[0] ?? "Check this row";
}

/** The row result of an error thrown while creating a record. */
function failure(adapter: ImportAdapter, row: number, error: unknown): ImportRowResult {
  if (error instanceof z.ZodError) {
    const fields = zodErrors(adapter, error);
    return errorResult(row, firstMessage(fields), fields);
  }
  if (error instanceof AppError) {
    const fields: FieldErrors = {};
    for (const [path, messages] of Object.entries(error.fields ?? {})) {
      for (const message of messages) addError(fields, fieldIdOf(adapter, path), message);
    }
    return errorResult(row, error.message, fields);
  }
  // Database errors can quote values; log only their code.
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : undefined;
  logger.warn({ type: adapter.type, row, code }, "import row failed");
  return errorResult(row, "This row could not be saved", {});
}

// ── Review and commit ────────────────────────────────────────────────────

/** The importing person, with import attribution on what the services write. */
function importContext(ctx: ServiceContext, user: UserPrincipal, db: Tx): ServiceContext {
  return {
    ...ctx,
    // A savepoint of the batch transaction: the services' own transactions nest inside it.
    db: db as unknown as Db,
    principal: { ...user, via: { kind: "import", id: user.id, label: user.name } },
  };
}

/** Runs one batch in `tx`; `review` only reports what would happen. */
async function processBatch(
  ctx: ServiceContext,
  user: UserPrincipal,
  tx: Tx,
  adapter: ImportAdapter,
  input: ImportReview,
  mode: "review" | "commit",
): Promise<ImportRowResult[]> {
  const specs = await loadFieldSpecs(tx, adapter, !!input.source);
  const columns = planColumns(specs, input.mapping);
  const rows = input.rows.map((row) => readRow(columns, row));
  await resolveReferences(ctx, tx, columns, rows);
  const state = adapter.prepare ? await adapter.prepare(tx) : undefined;
  // Keys of rows accepted in this batch and (review) earlier batches → row number.
  const accepted = new Map<string, number>(Object.entries(input.seen ?? {}));
  const results: ImportRowResult[] = [];
  const source = input.source;
  if (source) {
    const repeated = repeatedIds(input.rows, columns.find(({ field }) => field.id === "externalId")!.column);
    for (const { row, values, errors } of rows) {
      const externalId = values.get("externalId");
      if (typeof externalId === "string" && repeated.has(externalId))
        addError(errors, "externalId", REPEAT_PROBLEMS.repeatedId);
      if (Object.keys(errors).length) {
        results.push(errorResult(row.row, firstMessage(errors), errors));
        continue;
      }
      try {
        const result = await tx.transaction((savepoint) =>
          repeatRow(
            importContext(ctx, user, savepoint),
            adapter,
            state,
            source,
            row,
            values,
            accepted,
            mode === "commit",
          ),
        );
        if ("keys" in result) for (const key of result.keys ?? []) accepted.set(key, row.row);
        results.push(result);
      } catch (error) {
        results.push(failure(adapter, row.row, error));
      }
    }
    return results;
  }
  for (const { row, values, errors } of rows) {
    // Report every problem of the row: cells that could not be read, then the
    // create schema's messages on the other fields.
    const raw = adapter.toInput(values, state);
    if (!raw.ok) mergeErrors(errors, raw.errors);
    const parsed = raw.ok ? adapter.schema.safeParse(raw.input) : null;
    if (parsed && !parsed.success) mergeErrors(errors, zodErrors(adapter, parsed.error));
    if (!parsed?.success || Object.keys(errors).length > 0) {
      results.push(errorResult(row.row, firstMessage(errors), errors));
      continue;
    }
    const keys: DuplicateKey[] = adapter.keys(parsed.data);
    const earlier = keys.find((key) => accepted.has(key.key));
    if (earlier) {
      results.push({
        row: row.row,
        status: "duplicate",
        rule: earlier.rule,
        value: earlier.value,
        existingId: null,
        duplicateOfRow: accepted.get(earlier.key)!,
      });
      continue;
    }
    try {
      const outcome = await tx.transaction(async (savepoint) => {
        const existing = await adapter.findExisting(savepoint, keys);
        if (existing) return { kind: "duplicate", existing } as const;
        const id = await adapter.create(importContext(ctx, user, savepoint), parsed.data);
        return { kind: "created", id } as const;
      });
      if (outcome.kind === "duplicate") {
        results.push({
          row: row.row,
          status: "duplicate",
          rule: outcome.existing.key.rule,
          value: outcome.existing.key.value,
          existingId: outcome.existing.id,
          duplicateOfRow: null,
        });
        continue;
      }
      for (const key of keys) accepted.set(key.key, row.row);
      results.push(
        mode === "review"
          ? { row: row.row, status: "valid", keys: keys.map((key) => key.key) }
          : { row: row.row, status: "created", id: outcome.id },
      );
    } catch (error) {
      results.push(failure(adapter, row.row, error));
    }
  }
  return results;
}

function summarize(results: ImportRowResult[]): ImportResult {
  return {
    results,
    created: results.filter((result) => result.status === "created").length,
    updated: results.filter((result) => result.status === "updated").length,
    unchanged: results.filter((result) => result.status === "unchanged").length,
    duplicates: results.filter((result) => result.status === "duplicate").length,
    errors: results.filter((result) => result.status === "error").length,
  };
}

/** Thrown to roll a review back after its results are known. */
class ReviewRollback extends Error {
  constructor(readonly results: ImportRowResult[]) {
    super("review rollback");
  }
}

/** `POST /imports/{type}/review`: what commit would do with these rows; nothing is saved. */
export async function reviewImport(
  ctx: ServiceContext,
  type: string,
  input: ImportReview,
): Promise<ImportResult> {
  const user = requireAdmin(ctx);
  const adapter = importAdapter(type);
  try {
    await ctx.db.transaction(async (tx) => {
      throw new ReviewRollback(await processBatch(ctx, user, tx, adapter, input, "review"));
    });
  } catch (error) {
    if (error instanceof ReviewRollback) return summarize(error.results);
    throw error;
  }
  throw new Error("A review must roll back");
}

/** `POST /imports/{type}/commit`: saves the rows; each row succeeds or fails on its own. */
export async function commitImport(
  ctx: ServiceContext,
  type: string,
  input: ImportCommit,
): Promise<ImportResult> {
  const user = requireAdmin(ctx);
  const adapter = importAdapter(type);
  return ctx.db.transaction(async (tx) => {
    const { runId, source } = input;
    if (source && !runId) throw validationError({ runId: ["Start an import before saving changes"] });
    if (!runId) return summarize(await processBatch(ctx, user, tx, adapter, input, "commit"));
    // Serialize retries with commits and finish. Only fresh rows affect the totals.
    const [run] = await tx.select().from(importRuns).where(eq(importRuns.id, runId)).for("update");
    if (!run || run.createdBy !== user.id) throw notFound("This import no longer exists");
    if (run.entityType !== adapter.type || run.source !== (source ?? null))
      throw validationError({ runId: ["This import is for another record type or source"] });
    // A retried batch (the response was lost) gets the saved results instead of saving the rows twice.
    const saved = new Map<number, ImportRowResult>();
    const hashes = new Map<number, string>();
    for (const row of input.rows) hashes.set(row.row, fingerprint([input.mapping, row]));
    const receipts = await tx
      .select()
      .from(importReceipts)
      .where(and(eq(importReceipts.runId, runId), inArray(importReceipts.row, [...hashes.keys()])));
    for (const receipt of receipts) {
      if (receipt.fingerprint !== hashes.get(receipt.row))
        throw conflict("This row was already submitted with different values. Start a new import.");
      saved.set(receipt.row, receipt.result);
    }
    const rows = input.rows.filter((row) => !saved.has(row.row));
    if (rows.length) {
      if (run.status !== "running") throw conflict("This import has finished. Start a new one.");
      if (source) {
        // Two imports can otherwise both pass the same name check before either commits.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"imports:" + adapter.type}))`);
      }
      const results = await processBatch(ctx, user, tx, adapter, { ...input, rows }, "commit");
      await tx.insert(importReceipts).values(
        results.map((result) => ({
          runId,
          row: result.row,
          fingerprint: hashes.get(result.row)!,
          result,
        })),
      );
      for (const result of results) saved.set(result.row, result);
      const summary = summarize(results);
      await tx
        .update(importRuns)
        .set({
          createdCount: run.createdCount + summary.created,
          updatedCount: run.updatedCount + summary.updated,
          unchangedCount: run.unchangedCount + summary.unchanged,
          skippedCount: run.skippedCount + summary.duplicates,
          errorCount: run.errorCount + summary.errors,
        })
        .where(eq(importRuns.id, runId));
    }
    return summarize(input.rows.map((row) => saved.get(row.row)!));
  });
}

// ── Runs ─────────────────────────────────────────────────────────────────

type RunRow = typeof importRuns.$inferSelect & { createdByName: string | null };

function presentRun(row: RunRow): ImportRun {
  return {
    id: row.id,
    type: row.entityType as ImportRun["type"],
    source: row.source,
    fileName: row.fileName,
    status: row.status,
    totalRows: row.totalRows,
    createdCount: row.createdCount,
    updatedCount: row.updatedCount,
    unchangedCount: row.unchangedCount,
    skippedCount: row.skippedCount,
    errorCount: row.errorCount,
    createdBy: row.createdBy ? { id: row.createdBy, label: row.createdByName ?? "" } : null,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

async function loadRun(db: DbOrTx, id: string): Promise<RunRow | null> {
  const [row] = await db
    .select({ run: importRuns, createdByName: users.name })
    .from(importRuns)
    .leftJoin(users, eq(users.id, importRuns.createdBy))
    .where(eq(importRuns.id, id));
  return row ? { ...row.run, createdByName: row.createdByName } : null;
}

/** `POST /imports/runs`: starts the history entry of an import. */
export async function startImportRun(ctx: ServiceContext, input: ImportRunStart): Promise<ImportRun> {
  const user = requireAdmin(ctx);
  if (input.type === "deal" && !(await moduleEnabled("deals", ctx.db))) throw notFound();
  importAdapter(input.type);
  const [row] = await ctx.db
    .insert(importRuns)
    .values({
      entityType: input.type,
      source: input.source,
      fileName: input.fileName?.trim() || null,
      totalRows: input.totalRows,
      errorCount: input.errorRows ?? 0,
      skippedCount: input.duplicateRows ?? 0,
      createdBy: user.id,
    })
    .returning();
  return presentRun({ ...row!, createdByName: user.name });
}

/** `POST /imports/runs/{id}/finish`: closes the run and audits it. Finishing twice changes nothing. */
export async function finishImportRun(
  ctx: ServiceContext,
  id: string,
  input: ImportRunFinish,
): Promise<ImportRun> {
  const user = requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(importRuns).where(eq(importRuns.id, id)).for("update");
    if (!locked || locked.createdBy !== user.id) throw notFound("This import no longer exists");
    if (locked.status === "running") {
      await tx
        .update(importRuns)
        .set({ status: input.status, completedAt: new Date() })
        .where(eq(importRuns.id, id));
      await audit(tx, ctx, {
        action: "import",
        entityType: "import_run",
        entityId: id,
        changes: {
          type: locked.entityType,
          fileName: locked.fileName,
          status: input.status,
          totalRows: locked.totalRows,
          created: locked.createdCount,
          ...(locked.source
            ? { source: locked.source, updated: locked.updatedCount, unchanged: locked.unchangedCount }
            : {}),
          duplicates: locked.skippedCount,
          errors: locked.errorCount,
        },
      });
    }
    return presentRun((await loadRun(tx, id))!);
  });
}

/** `GET /imports/runs`: the latest imports, newest first. */
export async function listImportRuns(ctx: ServiceContext): Promise<{ items: ImportRun[] }> {
  requireAdmin(ctx);
  const rows = await ctx.db
    .select({ run: importRuns, createdByName: users.name })
    .from(importRuns)
    .leftJoin(users, eq(users.id, importRuns.createdBy))
    .orderBy(desc(importRuns.createdAt))
    .limit(50);
  return { items: rows.map((row) => presentRun({ ...row.run, createdByName: row.createdByName })) };
}
