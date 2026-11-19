import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { unguardFormula, type ImportRowResult } from "@crm/shared/api/imports";
import { errorCsv } from "./error-csv";

const headers = ["Name", "=Email", "Amount"];
const rows = [
  ["Ada", "ada@example.org", "10"],
  ['=HYPERLINK("https://example.org")', "bad", "-5"],
  ["Bob", "bob@example.org", "@SUM(1)"],
  ["Cleo, the second", 'say "hi"', "+1"],
];
const results: ImportRowResult[] = [
  { row: 1, status: "valid", keys: [] },
  { row: 4, status: "error", message: "Check", fields: { email: ["Invalid"] } },
  { row: 2, status: "error", message: "=cmd|' /C calc'!A0", fields: {} },
  {
    row: 3,
    status: "duplicate",
    rule: "email",
    value: "bob@example.org",
    existingId: null,
    duplicateOfRow: 1,
  },
];

function parse(csv: string): string[][] {
  expect(csv.startsWith("\uFEFF")).toBe(true);
  return Papa.parse<string[]>(csv.slice(1), { header: false, skipEmptyLines: true }).data;
}

describe("errorCsv", () => {
  it("lists only error rows in file order with their original cells and messages", () => {
    const csv = errorCsv({
      headers,
      rows,
      results,
      messagesOf: (result) => (result.status === "error" ? [result.message, "Second"] : []),
      labels: { row: "Row", errors: "Errors" },
    });
    const [header, ...data] = parse(csv);
    expect(header).toEqual(["Row", "Name", "'=Email", "Amount", "Errors"]);
    expect(data.map((row) => row[0])).toEqual(["2", "4"]);
    expect(data[1]).toEqual(["4", "Cleo, the second", 'say "hi"', "'+1", "Check; Second"]);
  });

  it("guards every cell a spreadsheet would run as a formula", () => {
    const csv = errorCsv({
      headers,
      rows,
      results,
      messagesOf: (result) => (result.status === "error" ? [result.message] : []),
      labels: { row: "@Row", errors: "-Errors" },
    });
    const [header, first] = parse(csv);
    expect(header![0]).toBe("'@Row");
    expect(header![4]).toBe("'-Errors");
    expect(first).toEqual(["2", '\'=HYPERLINK("https://example.org")', "bad", "'-5", "'=cmd|' /C calc'!A0"]);
    for (const cell of parse(csv).flat()) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
  });

  it("keeps failed-row values importable through repeated downloads", () => {
    const download = (cells: string[]) => {
      const csv = errorCsv({
        headers: ["Amount", "Note"],
        rows: [cells],
        results: [{ row: 1, status: "error", message: "Fix another field", fields: {} }],
        messagesOf: () => [],
        labels: { row: "Row", errors: "Errors" },
      });
      return parse(csv)[1]!.slice(1, 3);
    };
    const first = download(["-5", "''=Note"]);
    const second = download(first);
    expect(first).toEqual(["'-5", "''=Note"]);
    expect(second).toEqual(first);
    expect(second.map(unguardFormula)).toEqual(["-5", "'=Note"]);
  });

  it("has only a header when no row failed", () => {
    const csv = errorCsv({
      headers,
      rows,
      results: [results[0]!],
      messagesOf: () => [],
      labels: { row: "Row", errors: "Errors" },
    });
    expect(parse(csv)).toHaveLength(1);
  });
});
