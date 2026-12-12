import { describe, expect, it } from "vitest";
import type { FieldCatalog } from "@crm/shared/api/records";
import type { ImportFields } from "@crm/shared/api/imports";
import { localizeCatalog, localizeImportFields } from "./field-labels";
import { field } from "./test-utils";

const catalog: FieldCatalog = {
  entityType: "contact",
  groups: [],
  fields: [
    field({ key: "firstName", kind: "text", label: "First name" }),
    field({
      key: "emailStatus",
      kind: "select",
      label: "Status",
      options: [
        { value: "active", label: "Active", color: "blue", archived: false },
        { value: "bounced", label: "Bounced", color: "green", archived: false },
      ],
    }),
    field({ key: "ownerId", kind: "user", label: "Owner" }),
    field({ key: "custom.room", kind: "text", label: "Room" }),
    field({ key: "somethingNew", kind: "text", label: "Something new" }),
  ],
};

describe("localizeCatalog", () => {
  it("keeps the server's English labels in English", () => {
    expect(localizeCatalog(catalog, "en")).toBe(catalog);
  });

  it("translates built-in labels and options, not custom fields", () => {
    const labels = localizeCatalog(catalog, "de").fields.map((item) => item.label);
    expect(labels).toEqual(["Vorname", "E-Mail-Status", "Verantwortlich", "Room", "Something new"]);
    const status = localizeCatalog(catalog, "de").fields[1]!;
    expect(status.options?.map((option) => option.label)).toEqual(["Aktiv", "Unzustellbar"]);
    expect(status.options?.[0]).toMatchObject({ value: "active", color: "blue" });
  });

  it("translates a custom field never, even when its key looks built-in", () => {
    const custom: FieldCatalog = {
      entityType: "contact",
      groups: [],
      fields: [field({ key: "custom.email", kind: "text", label: "Work email", source: "custom" })],
    };
    expect(localizeCatalog(custom, "de").fields[0]!.label).toBe("Work email");
  });
});

describe("localizeImportFields", () => {
  it("translates the built-in import fields", () => {
    const fields: ImportFields = {
      type: "contact",
      requiredGroups: [["firstName", "lastName"]],
      duplicates: "email",
      fields: [
        { id: "email", label: "Email", source: "core", format: "email", required: false, example: "" },
        { id: "custom.size", label: "Size", source: "custom", format: "text", required: false, example: "" },
      ],
    };
    expect(localizeImportFields(fields, "de").fields.map((item) => item.label)).toEqual(["E-Mail", "Size"]);
  });
});
