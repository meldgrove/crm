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
    expect(normalizeFieldValue(field({ type: "email" }), "Ada@Example.org")).toEqual({
      ok: true,
      value: "ada@example.org",
    });
  });
});
