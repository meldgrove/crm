import { describe, expect, it } from "vitest";
import { guardFormula, type ImportField } from "@crm/shared/api/imports";
import { cleanCell, findOption, nameKey, parseCell } from "./formats";

const options: NonNullable<ImportField["options"]> = [
  { value: "north", label: "North", archived: false },
  { value: "south", label: "South", archived: false },
  { value: "x1", label: "Twin", archived: false },
  { value: "x2", label: "twin", archived: false },
];
const field = (format: ImportField["format"]) => ({ format, options });
const ok = (value: unknown) => ({ ok: true, value });
const failed = { ok: false };

describe("cleanCell", () => {
  it("trims, treats blanks as empty and removes the export's formula guard", () => {
    expect(cleanCell("  Ada ")).toBe("Ada");
    expect(cleanCell("   ")).toBeNull();
    expect(cleanCell(null)).toBeNull();
    expect(cleanCell("'=SUM(A1)")).toBe("=SUM(A1)");
    expect(cleanCell("'+49 30 123")).toBe("+49 30 123");
    expect(cleanCell("'quoted'")).toBe("'quoted'");
    expect(guardFormula("=Note")).toBe("'=Note");
    expect(guardFormula("'=Note")).toBe("''=Note");
    expect(cleanCell(guardFormula("'=Note"))).toBe("'=Note");
  });
});

describe("parseCell", () => {
  it("keeps text kinds as text", () => {
    for (const format of ["text", "email", "phone", "url", "user_email", "team_name"] as const) {
      expect(parseCell(field(format), "Some value")).toEqual(ok("Some value"));
    }
  });

  it("reads numbers with a dot decimal separator only", () => {
    expect(parseCell(field("number"), "1234.50")).toEqual(ok(1234.5));
    expect(parseCell(field("number"), "-3")).toEqual(ok(-3));
    expect(parseCell(field("number"), ".5")).toEqual(ok(0.5));
    expect(parseCell(field("number"), "1.234,50")).toMatchObject(failed);
    expect(parseCell(field("number"), "1,234.50")).toMatchObject(failed);
    expect(parseCell(field("number"), "12 EUR")).toMatchObject(failed);
    expect(parseCell(field("number"), "1e5")).toMatchObject(failed);
  });

  it("reads ISO dates and rejects local formats and impossible days", () => {
    expect(parseCell(field("date"), "2026-03-31")).toEqual(ok("2026-03-31"));
    expect(parseCell(field("date"), "31.03.2026")).toMatchObject({
      ok: false,
      message: expect.stringContaining("YYYY-MM-DD"),
    });
    expect(parseCell(field("date"), "2026-02-30")).toMatchObject(failed);
  });

  it("reads datetimes only with a time zone offset", () => {
    expect(parseCell(field("datetime"), "2026-03-31T18:00:00+02:00")).toEqual(ok("2026-03-31T16:00:00.000Z"));
    expect(parseCell(field("datetime"), "2026-03-31T18:00Z")).toEqual(ok("2026-03-31T18:00:00.000Z"));
    expect(parseCell(field("datetime"), "2026-03-31T18:00:00")).toMatchObject(failed);
    expect(parseCell(field("datetime"), "2026-03-31 18:00:00+02:00")).toMatchObject(failed);
    expect(parseCell(field("datetime"), "2027-02-29T09:00:00+01:00")).toMatchObject(failed);
  });

  it("reads true and false in any case", () => {
    expect(parseCell(field("boolean"), "true")).toEqual(ok(true));
    expect(parseCell(field("boolean"), "FALSE")).toEqual(ok(false));
    expect(parseCell(field("boolean"), "yes")).toMatchObject(failed);
    expect(parseCell(field("boolean"), "1")).toMatchObject(failed);
  });

  it("reads select options by value or unique label", () => {
    expect(parseCell(field("select"), "north")).toEqual(ok("north"));
    expect(parseCell(field("select"), "South")).toEqual(ok("south"));
    expect(parseCell(field("select"), "south")).toEqual(ok("south"));
    expect(parseCell(field("select"), "Twin")).toMatchObject({
      ok: false,
      message: expect.stringContaining("Several options"),
    });
    expect(parseCell(field("select"), "x2")).toEqual(ok("x2"));
    expect(parseCell(field("select"), "East")).toMatchObject(failed);
  });

  it("reads multi-selects, lists and email lists as JSON arrays", () => {
    expect(parseCell(field("multi_select"), '["north","South","north"]')).toEqual(ok(["north", "south"]));
    expect(parseCell(field("multi_select"), "north, south")).toMatchObject(failed);
    expect(parseCell(field("multi_select"), '["East"]')).toMatchObject(failed);
    expect(parseCell(field("list"), '[" Donor ","VIP",""]')).toEqual(ok(["Donor", "VIP"]));
    expect(parseCell(field("list"), "Donor; VIP")).toMatchObject(failed);
    expect(parseCell(field("list"), "[1,2]")).toMatchObject(failed);
    expect(parseCell(field("email_list"), '["A@Example.org"]')).toEqual(ok(["a@example.org"]));
    expect(parseCell(field("email_list"), "a@example.org")).toMatchObject({
      ok: false,
      message: expect.stringContaining("JSON array"),
    });
  });
});

describe("findOption and nameKey", () => {
  it("prefers the permanent value over a label", () => {
    expect(
      findOption([...options, { value: "South", label: "Other", archived: false }], "South"),
    ).toMatchObject({
      value: "South",
    });
  });

  it("normalizes names for matching", () => {
    expect(nameKey("  Green   Garden  Club ")).toBe("green garden club");
  });
});
