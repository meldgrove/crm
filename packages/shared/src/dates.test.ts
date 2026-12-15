import { describe, expect, it } from "vitest";
import { contactCreateSchema, contactOrganizationPatchSchema } from "./api/contacts";
import { dealPatchSchema } from "./api/deals";
import { saveFollowUpSchema } from "./api/follow-ups";
import { normalizeFieldValue } from "./custom-fields";

const message = "Enter the year with four digits";

describe("years of dates", () => {
  it.each([
    ["birthday", contactCreateSchema, { firstName: "Ada", birthday: "0085-05-01" }],
    ["link start", contactOrganizationPatchSchema, { startDate: "0026-12-31" }],
    ["close date", dealPatchSchema, { version: 1, expectedCloseDate: "0026-12-31" }],
    ["closed at", dealPatchSchema, { version: 1, closedAt: "0026-12-31" }],
    [
      "follow-up",
      saveFollowUpSchema,
      { revision: null, value: { action: "Call", dueDate: "0026-12-31", remind: false } },
    ],
  ])("refuses a year before 1000 as %s", (_name, schema, input) => {
    const result = schema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([message]);
  });

  const definition = (type: "date" | "datetime") => ({
    type,
    options: [],
    validation: {},
    isRequired: false,
    label: "Visit",
  });

  it("refuses it in custom fields, but keeps a value stored before", () => {
    expect(normalizeFieldValue(definition("date"), "0026-12-31")).toEqual({ ok: false, message });
    expect(normalizeFieldValue(definition("datetime"), "0026-12-31T10:00:00Z")).toEqual({
      ok: false,
      message,
    });
    expect(normalizeFieldValue(definition("date"), "0026-12-31", "0026-12-31")).toEqual({
      ok: true,
      value: "0026-12-31",
    });
    expect(normalizeFieldValue(definition("date"), "1815-12-10")).toEqual({ ok: true, value: "1815-12-10" });
  });
});
