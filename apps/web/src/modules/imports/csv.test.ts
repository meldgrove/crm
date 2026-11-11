import { describe, expect, it } from "vitest";
import { CsvError, parseCsv, readCsvFile, type CsvProblem } from "./csv";
import { nextBatch, toImportRow } from "./batches";

function problem(run: () => unknown): CsvProblem {
  try {
    run();
  } catch (error) {
    if (error instanceof CsvError) return error.problem;
    throw error;
  }
  throw new Error("expected a CsvError");
}

describe("parseCsv", () => {
  it("detects the delimiter, skips blank lines and pads short rows", () => {
    const file = parseCsv(
      "\uFEFFName;Email;City\r\nAda;ada@example.org;London\r\n\r\nBob;bob@example.org\r\n",
    );
    expect(file.delimiter).toBe(";");
    expect(file.headers).toEqual(["Name", "Email", "City"]);
    expect(file.rows).toEqual([
      ["Ada", "ada@example.org", "London"],
      ["Bob", "bob@example.org", ""],
    ]);
    expect(parseCsv("A\tB\n1\t2").rows).toEqual([["1", "2"]]);
    expect(parseCsv('Name,Tags\n"Moreno, Ada","[""a"",""b""]"').rows).toEqual([["Moreno, Ada", '["a","b"]']]);
  });

  it("refuses files it can't import safely", () => {
    expect(problem(() => parseCsv("  \n"))).toEqual({ code: "empty" });
    expect(problem(() => parseCsv("Name,Email\n"))).toEqual({ code: "no_rows" });
    expect(problem(() => parseCsv("Name,,Email\n1,2,3"))).toEqual({ code: "blank_header", column: 2 });
    expect(problem(() => parseCsv("Name,name\n1,2"))).toEqual({ code: "duplicate_header", header: "name" });
    expect(problem(() => parseCsv("Name,Email\n1,2\n3,4,5"))).toEqual({ code: "too_many_cells", row: 2 });
    expect(parseCsv("Name,Email\n1,2,").rows).toEqual([["1", "2"]]);
    const wide = Array.from({ length: 201 }, (_, index) => `C${index}`).join(",");
    expect(problem(() => parseCsv(`${wide}\n1`))).toEqual({ code: "too_many_columns", count: 201 });
    const long = `Name\n${Array.from({ length: 10_001 }, (_, index) => `P${index}`).join("\n")}`;
    expect(problem(() => parseCsv(long))).toEqual({ code: "too_many_rows", count: 10_001 });
    expect(parseCsv(`Name\n${Array.from({ length: 10_000 }, () => "x").join("\n")}`).rows).toHaveLength(
      10_000,
    );
  });

  it("reads only UTF-8 files of at most 10 MiB", async () => {
    const latin1 = new File(
      [new Uint8Array([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72])],
      "a.csv",
    );
    await expect(readCsvFile(latin1)).rejects.toMatchObject({ problem: { code: "not_utf8" } });
    const utf8 = new File(["Name\nMüller"], "b.csv");
    await expect(readCsvFile(utf8)).resolves.toMatchObject({ name: "b.csv", rows: [["Müller"]] });
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.csv");
    await expect(readCsvFile(big)).rejects.toMatchObject({ problem: { code: "too_large" } });
  });
});

describe("batches", () => {
  it("sends only mapped columns and splits batches by rows and bytes", () => {
    expect(toImportRow(["A", "B"], ["1", "2"], 7, { B: "email" })).toEqual({ row: 7, values: { B: "2" } });
    const rows = Array.from({ length: 1200 }, (_, index) => ({ row: index + 1, values: { A: "x" } }));
    expect(nextBatch(rows, 0, (part) => ({ rows: part }))).toHaveLength(500);
    expect(nextBatch(rows, 1000, (part) => ({ rows: part }))).toHaveLength(200);
    expect(nextBatch(rows, 0, (part) => ({ rows: part }), 100)).toHaveLength(100);
    const heavy = Array.from({ length: 10 }, (_, index) => ({
      row: index + 1,
      values: { A: "x".repeat(1_000_000) },
    }));
    expect(nextBatch(heavy, 0, (part) => ({ rows: part }))).toHaveLength(2);
    const huge = [{ row: 9, values: { A: "x".repeat(3_100_000) } }];
    expect(() => nextBatch(huge, 0, (part) => ({ rows: part }))).toThrow(/Row 9/);
  });
});
