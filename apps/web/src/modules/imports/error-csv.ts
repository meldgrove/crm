import Papa from "papaparse";
import { guardFormula, unguardFormula, type ImportRowResult } from "@crm/shared/api/imports";

/**
 * The rows that could not be imported, as CSV to correct and import again:
 * the row number, the original cells and the messages. Every cell, header
 * and message that a spreadsheet would run as a formula gets a leading
 * apostrophe. An import removes the formula guard again.
 */
export function errorCsv(options: {
  headers: readonly string[];
  /** All data rows of the file; row n is `rows[n - 1]`. */
  rows: readonly (readonly string[])[];
  results: readonly ImportRowResult[];
  /** The messages of one result, in the person's language. */
  messagesOf: (result: ImportRowResult) => string[];
  labels: { row: string; errors: string };
}): string {
  const failed = options.results.filter((result) => result.status === "error").sort((a, b) => a.row - b.row);
  const header = [options.labels.row, ...options.headers, options.labels.errors].map(guardFormula);
  const data = failed.map((result) => [
    String(result.row),
    // Use the same guard as the importer when a row comes from an earlier download.
    ...options.headers.map((_, index) =>
      guardFormula(unguardFormula(options.rows[result.row - 1]?.[index] ?? "")),
    ),
    guardFormula(options.messagesOf(result).join("; ")),
  ]);
  // The byte order mark lets spreadsheet programs open the file as UTF-8.
  return `\uFEFF${Papa.unparse({ fields: header, data }, { newline: "\r\n" })}`;
}
