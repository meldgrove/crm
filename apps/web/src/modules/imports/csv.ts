import Papa from "papaparse";
import { IMPORT_LIMITS } from "@crm/shared/api/imports";

/** A CSV file read in the browser: header names and data rows (cells by column). */
export type CsvFile = {
  name: string;
  headers: string[];
  rows: string[][];
  delimiter: string;
};

/** Why a file can't be imported; the page shows each in the person's language. */
export type CsvProblem =
  | { code: "too_large" }
  | { code: "not_utf8" }
  | { code: "empty" }
  | { code: "no_rows" }
  | { code: "too_many_rows"; count: number }
  | { code: "too_many_columns"; count: number }
  | { code: "blank_header"; column: number }
  | { code: "duplicate_header"; header: string }
  | { code: "too_many_cells"; row: number }
  | { code: "quotes"; row: number };

export class CsvError extends Error {
  constructor(readonly problem: CsvProblem) {
    super(problem.code);
    this.name = "CsvError";
  }
}

/**
 * Parses CSV text: the delimiter (comma, semicolon, tab or bar) is detected,
 * blank lines are skipped, the first row holds unique, non-empty column
 * names. Rows with fewer cells are padded; rows with more cells than the
 * header are refused (their extra cells would be lost).
 */
export function parseCsv(text: string, name = "import.csv"): CsvFile {
  const content = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (!content.trim()) throw new CsvError({ code: "empty" });
  const result = Papa.parse<string[]>(content, {
    header: false,
    skipEmptyLines: "greedy",
    delimitersToGuess: [",", ";", "\t", "|"],
  });
  const quoteError = result.errors.find((error) => error.type === "Quotes");
  if (quoteError) throw new CsvError({ code: "quotes", row: (quoteError.row ?? 0) + 1 });
  const [header, ...data] = result.data;
  if (!header || header.length === 0) throw new CsvError({ code: "empty" });
  const headers = header.map((cell) => cell.trim());
  if (headers.length > IMPORT_LIMITS.columns) {
    throw new CsvError({ code: "too_many_columns", count: headers.length });
  }
  const blank = headers.findIndex((cell) => cell === "");
  if (blank >= 0) throw new CsvError({ code: "blank_header", column: blank + 1 });
  const seen = new Set<string>();
  for (const cell of headers) {
    const key = cell.toLowerCase();
    if (seen.has(key)) throw new CsvError({ code: "duplicate_header", header: cell });
    seen.add(key);
  }
  if (data.length === 0) throw new CsvError({ code: "no_rows" });
  if (data.length > IMPORT_LIMITS.rows) throw new CsvError({ code: "too_many_rows", count: data.length });
  const rows = data.map((cells, index) => {
    if (cells.length > headers.length) {
      // Trailing empty cells (a separator at the end of the line) are harmless.
      if (cells.slice(headers.length).some((cell) => cell.trim() !== "")) {
        throw new CsvError({ code: "too_many_cells", row: index + 1 });
      }
      return cells.slice(0, headers.length);
    }
    return cells.length < headers.length
      ? [...cells, ...Array<string>(headers.length - cells.length).fill("")]
      : cells;
  });
  return { name, headers, rows, delimiter: result.meta.delimiter };
}

/** Reads a CSV file: at most 10 MiB, UTF-8 encoded. */
export async function readCsvFile(file: File): Promise<CsvFile> {
  if (file.size > IMPORT_LIMITS.fileBytes) throw new CsvError({ code: "too_large" });
  const buffer = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new CsvError({ code: "not_utf8" });
  }
  return parseCsv(text, file.name);
}
