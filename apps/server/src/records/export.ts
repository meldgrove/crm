import Papa from "papaparse";
import { guardFormula } from "@crm/shared/api/imports";
import { EXPORT_ROW_LIMIT, type ExportRequest } from "@crm/shared/api/records";
import type { RecordType } from "@crm/shared/entities";
import { roleAtLeast } from "@crm/shared/roles";
import type { ServiceContext } from "../core/context";
import { audit } from "../core/audit";
import { forbidden, validationError } from "../http/errors";
import type { ResolvedField } from "./fields";
import { countRows, prepareList, selectRows, type PreparedList } from "./listing";

type Ref = { id?: unknown; label?: unknown; kind?: unknown };

function optionLabel(field: ResolvedField, value: unknown): string {
  const option = field.options?.find((candidate) => candidate.value === value);
  if (!option) return String(value);
  return option.archived ? `${option.label} (Archived)` : option.label;
}

/** One CSV cell: option labels, names of people and records, ISO dates. */
function formatCell(field: ResolvedField, value: unknown): string {
  if (value === null || value === undefined) return "";
  switch (field.kind) {
    case "number":
    case "currency":
      return typeof value === "number" ? String(value) : guardFormula(String(value));
    case "boolean":
      return value === true ? "Yes" : value === false ? "No" : "";
    case "select":
      return guardFormula(optionLabel(field, value));
    case "multi_select":
      return guardFormula(
        (Array.isArray(value) ? value : [value]).map((item) => optionLabel(field, item)).join("; "),
      );
    case "tags":
    case "text_list":
      return guardFormula((Array.isArray(value) ? value : [value]).map(String).join("; "));
    case "user":
    case "team":
    case "relation":
      return guardFormula(String((value as Ref).label ?? ""));
    case "actor": {
      const actor = value as Ref;
      return guardFormula(String(actor.label ?? actor.kind ?? ""));
    }
    default:
      return guardFormula(typeof value === "string" ? value : JSON.stringify(value));
  }
}

export type CsvExport = { csv: string; filename: string; rowCount: number };

/**
 * `POST /<records>/export`: the list as CSV, with the list's search,
 * filters, sort and columns (in order). At most EXPORT_ROW_LIMIT rows;
 * a larger view is refused with a 422, never truncated. Audited.
 */
export async function exportRecords(
  ctx: ServiceContext,
  type: RecordType,
  request: ExportRequest,
): Promise<CsvExport> {
  if (!roleAtLeast(ctx.principal.role, "member")) throw forbidden("Viewers can't export records");
  const list = await prepareList(ctx, type, {
    q: request.q,
    filter: request.filter,
    sort: request.sort,
    direction: request.direction,
    columns: request.columns,
    ids: request.ids,
  });
  return exportPrepared(ctx, list, request);
}

export async function exportPrepared(
  ctx: ServiceContext,
  list: PreparedList,
  request: ExportRequest,
  extra?: { pipelineId: string | null },
): Promise<CsvExport> {
  const { definition } = list;
  // A single statement keeps records from moving between pages during an export,
  // including when the idempotency handler already owns the transaction.
  const records = await selectRows(ctx, list, EXPORT_ROW_LIMIT + 1, 0);
  if (records.length > EXPORT_ROW_LIMIT) {
    const total = await countRows(ctx.db, list);
    const size = total > EXPORT_ROW_LIMIT ? total : `more than ${EXPORT_ROW_LIMIT}`;
    const message = `This view has ${size} ${definition.noun.other}; exports are limited to ${EXPORT_ROW_LIMIT}. Narrow the search or filters first.`;
    throw validationError({ _: [message] }, message);
  }
  const rows = records.map((row) => list.columns.map((field) => formatCell(field, row.values[field.key])));
  const csv = Papa.unparse(
    { fields: list.columns.map((field) => guardFormula(field.label)), data: rows },
    { newline: "\r\n" },
  );
  await audit(ctx.db, ctx, {
    action: "export",
    entityType: definition.type,
    changes: {
      rowCount: rows.length,
      columns: list.columns.map((field) => field.key),
      q: request.q ?? null,
      filter: request.filter ?? null,
      ...extra,
      selected: request.ids?.length ?? null,
    },
  });
  const date = new Date().toISOString().slice(0, 10);
  return { csv, filename: `${definition.noun.other}-${date}.csv`, rowCount: rows.length };
}
