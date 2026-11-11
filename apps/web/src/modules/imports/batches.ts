import { IMPORT_LIMITS, type ImportRow } from "@crm/shared/api/imports";
import type { ColumnMapping } from "./mapping";

const encoder = new TextEncoder();

/** The size of a JSON request body in bytes. */
export function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

/** A row as the API takes it: its number in the file and the cells of mapped columns only. */
export function toImportRow(
  headers: readonly string[],
  cells: readonly string[],
  row: number,
  mapping: ColumnMapping,
): ImportRow {
  const values: Record<string, string> = {};
  headers.forEach((header, index) => {
    if (mapping[header] !== undefined) values[header] = cells[index] ?? "";
  });
  return { row, values };
}

/** A single row larger than the request limit. */
export class RowTooLargeError extends Error {
  constructor(readonly row: number) {
    super(`Row ${row} is larger than 3 MB`);
    this.name = "RowTooLargeError";
  }
}

/**
 * The next batch: the most rows from `start` (at most `maxRows`) whose
 * request body, built by `body`, fits in the 3 MB request limit.
 */
export function nextBatch(
  rows: readonly ImportRow[],
  start: number,
  body: (batch: ImportRow[]) => unknown,
  maxRows: number = IMPORT_LIMITS.batchRows,
): ImportRow[] {
  const limit = Math.min(maxRows, IMPORT_LIMITS.batchRows, rows.length - start);
  const fits = (count: number) =>
    jsonBytes(body(rows.slice(start, start + count))) <= IMPORT_LIMITS.batchBytes;
  if (fits(limit)) return rows.slice(start, start + limit);
  let low = 0;
  let high = limit - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  if (low === 0) throw new RowTooLargeError(rows[start]!.row);
  return rows.slice(start, start + low);
}
