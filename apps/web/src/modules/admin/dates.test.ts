import { describe, expect, it } from "vitest";
import { dayStartInZone, durationParts } from "./dates";

describe("dayStartInZone", () => {
  it("returns the start of a calendar day in a time zone", () => {
    expect(dayStartInZone("2026-05-01", "UTC")).toBe("2026-05-01T00:00:00.000Z");
    expect(dayStartInZone("2026-05-01", "America/New_York")).toBe("2026-05-01T04:00:00.000Z");
    expect(dayStartInZone("2026-01-15", "Asia/Tokyo")).toBe("2026-01-14T15:00:00.000Z");
    // The exclusive end of the day.
    expect(dayStartInZone("2026-05-01", "UTC", 1)).toBe("2026-05-02T00:00:00.000Z");
  });

  it("handles days on which clocks change", () => {
    // New York moves to daylight saving time on 8 March 2026 (at 2:00).
    expect(dayStartInZone("2026-03-08", "America/New_York")).toBe("2026-03-08T05:00:00.000Z");
    expect(dayStartInZone("2026-03-08", "America/New_York", 1)).toBe("2026-03-09T04:00:00.000Z");
  });

  it("rejects malformed dates", () => {
    expect(dayStartInZone("05/01/2026", "UTC")).toBeNull();
  });
});

describe("durationParts", () => {
  it("picks a readable unit", () => {
    expect(durationParts(42)).toEqual({ unit: "seconds", count: 42 });
    expect(durationParts(600)).toEqual({ unit: "minutes", count: 10 });
    expect(durationParts(7200)).toEqual({ unit: "hours", count: 2 });
    expect(durationParts(3 * 86_400)).toEqual({ unit: "days", count: 3 });
  });
});
