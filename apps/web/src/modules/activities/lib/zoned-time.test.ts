import { describe, expect, it } from "vitest";
import { fromZonedInput, toZonedInput, zonedDay } from "./zoned-time";

describe("zoned wall times", () => {
  it("converts between instants and wall times of a zone, across daylight saving", () => {
    // New York: UTC-5 in winter, UTC-4 in summer.
    expect(fromZonedInput("2026-01-15T09:30", "America/New_York")?.toISOString()).toBe(
      "2026-01-15T14:30:00.000Z",
    );
    expect(fromZonedInput("2026-07-15T09:30", "America/New_York")?.toISOString()).toBe(
      "2026-07-15T13:30:00.000Z",
    );
    expect(fromZonedInput("2026-07-15T09:30", "Asia/Kolkata")?.toISOString()).toBe(
      "2026-07-15T04:00:00.000Z",
    );
    expect(toZonedInput(new Date("2026-07-15T13:30:00Z"), "America/New_York")).toBe("2026-07-15T09:30");
    expect(toZonedInput(new Date("2026-03-01T00:15:00Z"), "UTC")).toBe("2026-03-01T00:15");
    expect(fromZonedInput("not a date", "UTC")).toBeNull();
    expect(fromZonedInput("0026-07-15T09:30", "UTC")).toBeNull();
  });

  it("finds the calendar day in the zone", () => {
    const instant = new Date("2026-07-15T02:00:00Z");
    expect(zonedDay(instant, "UTC")).toBe("2026-07-15");
    expect(zonedDay(instant, "America/New_York")).toBe("2026-07-14");
  });
});
