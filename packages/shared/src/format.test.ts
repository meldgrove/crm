import { describe, expect, it } from "vitest";
import { createFormatter, contactName } from "./format";

describe("createFormatter", () => {
  const base = { locale: "en" as const, timeZone: "Europe/Amsterdam" };
  it("formats dates in the chosen style and zone", () => {
    const iso = createFormatter({ ...base, dateFormat: "iso", numberFormat: "1,234.56" });
    expect(iso.date("2026-03-01T23:30:00Z")).toBe("2026-03-02");
    // Date-only values keep their calendar day.
    expect(iso.date("2026-03-01")).toBe("2026-03-01");
    const dayFirst = createFormatter({ ...base, dateFormat: "day-first", numberFormat: "1.234,56" });
    expect(dayFirst.date("2026-03-01")).toBe("01/03/2026");
    expect(dayFirst.number(1234.5, 2)).toBe("1.234,50");
  });

  it("formats currency", () => {
    const f = createFormatter({ ...base, dateFormat: "iso", numberFormat: "1,234.56" });
    expect(f.currency("1500", "EUR")).toBe("€1,500.00");
  });
});

describe("contactName", () => {
  it("joins the parts that exist", () => {
    expect(contactName({ firstName: "Ada", lastName: "Moreno" })).toBe("Ada Moreno");
    expect(contactName({ firstName: null, lastName: "Moreno" })).toBe("Moreno");
  });
});
