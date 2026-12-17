import { describe, expect, it } from "vitest";
import { normalizeFieldValue, type CustomFieldDefinition } from "./custom-fields";

const field = (overrides: Partial<CustomFieldDefinition>) =>
  ({
    type: "text",
    options: [],
    validation: {},
    isRequired: false,
    label: "Field",
    ...overrides,
  }) as CustomFieldDefinition;

describe("normalizeFieldValue", () => {
  it("requires required values and clears empty ones", () => {
    expect(normalizeFieldValue(field({ isRequired: true }), "")).toEqual({
      ok: false,
      message: "Field is required",
    });
    expect(normalizeFieldValue(field({}), "  ")).toEqual({ ok: true, value: null });
  });

  it("keeps archived options only when already held", () => {
    const options = [{ value: "old", label: "Old", color: "gray" as const, archived: true }];
    const select = field({ type: "select", options });
    expect(normalizeFieldValue(select, "old").ok).toBe(false);
    expect(normalizeFieldValue(select, "old", "old")).toEqual({ ok: true, value: "old" });
  });

  it("validates numbers, dates and emails", () => {
    expect(normalizeFieldValue(field({ type: "number", validation: { max: 5 } }), "7").ok).toBe(false);
    expect(normalizeFieldValue(field({ type: "date" }), "2026-02-28").ok).toBe(true);
    expect(normalizeFieldValue(field({ type: "date" }), "2026-02-30").ok).toBe(false);
    expect(normalizeFieldValue(field({ type: "date" }), "30.01.2026").ok).toBe(false);
    const datetime = field({ type: "datetime" });
    expect(normalizeFieldValue(datetime, "2026-03-31T18:00:00+02:00")).toEqual({
      ok: true,
      value: "2026-03-31T16:00:00.000Z",
    });
    expect(normalizeFieldValue(datetime, "2027-02-29T09:00:00+01:00").ok).toBe(false);
    expect(normalizeFieldValue(datetime, "2026-03-31 18:00 (Zeit)").ok).toBe(false);
    expect(normalizeFieldValue(field({ type: "email" }), "Ada@Example.org")).toEqual({
      ok: true,
      value: "ada@example.org",
    });
  });

  // Any member and any API key with a write scope can send such a value.
  it("refuses a very long email address without blocking the server", () => {
    const start = performance.now();
    expect(normalizeFieldValue(field({ type: "email" }), `a@${".".repeat(200_000)}@`).ok).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("limits the length of a URL as it is stored", () => {
    const url = field({ type: "url" });
    const longest = `https://example.org/${"a".repeat(1980)}`;
    expect(normalizeFieldValue(url, longest)).toEqual({ ok: true, value: longest });
    expect(normalizeFieldValue(url, `${longest}a`).ok).toBe(false);
    // Encoded, each of these takes six characters.
    expect(normalizeFieldValue(url, `https://example.org/${"ü".repeat(500)}`).ok).toBe(false);
  });
});
