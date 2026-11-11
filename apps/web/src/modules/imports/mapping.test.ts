import { describe, expect, it } from "vitest";
import type { ImportField } from "@crm/shared/api/imports";
import { autoMap, missingRequired, normalizeHeader } from "./mapping";

const field = (id: string, label: string, extra: Partial<ImportField> = {}): ImportField => ({
  id,
  label,
  source: id.startsWith("custom.") ? "custom" : "core",
  format: "text",
  required: false,
  example: "Text",
  ...extra,
});

const fields = [
  field("firstName", "First name"),
  field("lastName", "Last name"),
  field("email", "Email", { format: "email" }),
  field("phone", "Phone"),
  field("addressPostalCode", "Postal code"),
  field("ownerId", "Owner", { format: "user_email" }),
  field("custom.member_since", "Member since", { format: "date" }),
  field("custom.region", "Region", { format: "select" }),
  field("custom.region_code", "Area"),
];

describe("normalizeHeader", () => {
  it("ignores case, spaces, punctuation and accents", () => {
    expect(normalizeHeader(" E-Mail ")).toBe("email");
    expect(normalizeHeader("first_name")).toBe("firstname");
    expect(normalizeHeader("Straße")).toBe("strasse");
    expect(normalizeHeader("Pâté")).toBe("pate");
  });
});

describe("autoMap", () => {
  it("maps columns by label, id and custom key", () => {
    expect(
      autoMap(["First Name", "last_name", "E-Mail", "member_since", "custom.region", "Notes"], fields),
    ).toEqual({
      "First Name": "firstName",
      last_name: "lastName",
      "E-Mail": "email",
      member_since: "custom.member_since",
      "custom.region": "custom.region",
    });
  });

  it("maps common English and German column names", () => {
    expect(autoMap(["Vorname", "Nachname", "Telefon", "PLZ", "Owner email"], fields)).toEqual({
      Vorname: "firstName",
      Nachname: "lastName",
      Telefon: "phone",
      PLZ: "addressPostalCode",
      "Owner email": "ownerId",
    });
  });

  it("maps each field once and leaves ambiguous columns unmapped", () => {
    const twins = [...fields, field("custom.email", "Email")];
    expect(autoMap(["Email", "Phone", "phone"], twins)).toEqual({ Phone: "phone" });
    expect(autoMap(["Email", "E-mail"], fields)).toEqual({ Email: "email" });
  });

  it("skips aliases of fields the type doesn't have", () => {
    expect(autoMap(["Vorname"], [field("name", "Name")])).toEqual({});
  });
});

describe("missingRequired", () => {
  it("lists required fields and groups without a column", () => {
    const required = [...fields, field("custom.level", "Level", { required: true })];
    const groups = [["firstName", "lastName"]];
    expect(missingRequired({ A: "email" }, required, groups)).toEqual({
      fields: [expect.objectContaining({ id: "custom.level" })],
      groups: [[expect.objectContaining({ id: "firstName" }), expect.objectContaining({ id: "lastName" })]],
    });
    expect(missingRequired({ A: "lastName", B: "custom.level" }, required, groups)).toEqual({
      fields: [],
      groups: [],
    });
  });
});
