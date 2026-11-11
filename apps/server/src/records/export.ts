import Papa from "papaparse";
import { EXPORT_ROW_LIMIT, type ExportRequest } from "@crm/shared/api/records";
import type { RecordType } from "@crm/shared/entities";
import { roleAtLeast } from "@crm/shared/roles";
import type { ServiceContext } from "../core/context";
import { audit } from "../core/audit";
import { forbidden, validationError } from "../http/errors";
import type { ResolvedField } from "./fields";
import { countRows, prepareList, selectRows } from "./listing";

const BATCH = 1000;

type Ref = { id?: unknown; label?: unknown; kind?: unknown };

function optionLabel(field: ResolvedField, value: unknown): string {
  const option = field.options?.find((candidate) => candidate.value === value);
  if (!option) return String(value);
  return option.archived ? `${option.label} (Archived)` : option.label;
}

/** Cells starting like a formula are prefixed so spreadsheets show them as text. */
function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** One CSV cell: option labels, names of people and records, ISO dates. */
export function formatCell(field: ResolvedField, value: unknown): string {
  if (value === null || value === undefined) return "";
  switch (field.kind) {
    case "number":
    case "currency":
      return typeof value === "number" ? String(value) : safeText(String(value));
    case "boolean":
      return value === true ? "Yes" : value === false ? "No" : "";
    case "select":
      return safeText(optionLabel(field, value));
    case "multi_select":
      return safeText(
        (Array.isArray(value) ? value : [value]).map((item) => optionLabel(field, item)).join("; "),
      );
    case "tags":
    case "text_list":
      return safeText((Array.isArray(value) ? value : [value]).map(String).join("; "));
    case "user":
    case "team":
    case "relation":
      return safeText(String((value as Ref).label ?? ""));
    case "actor": {
      const actor = value as Ref;
      return safeText(String(actor.label ?? actor.kind ?? ""));
    }
    default:
      return safeText(typeof value === "string" ? value : JSON.stringify(value));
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
  const { definition } = list;
  const total = await countRows(ctx.db, list);
  if (total > EXPORT_ROW_LIMIT) {
    const message = `This view has ${total} ${definition.noun.other}; exports are limited to ${EXPORT_ROW_LIMIT}. Narrow the search or filters first.`;
    throw validationError({ _: [message] }, message);
  }
  const rows: string[][] = [];
  for (let offset = 0; offset < total; offset += BATCH) {
    const batch = await selectRows(ctx, list, BATCH, offset);
    for (const row of batch) rows.push(list.columns.map((field) => formatCell(field, row.values[field.key])));
    if (batch.length < BATCH) break;
  }
  const csv = Papa.unparse(
    { fields: list.columns.map((field) => field.label), data: rows },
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
      selected: request.ids?.length ?? null,
    },
  });
  const date = new Date().toISOString().slice(0, 10);
  return { csv, filename: `${definition.noun.other}-${date}.csv`, rowCount: rows.length };
}
