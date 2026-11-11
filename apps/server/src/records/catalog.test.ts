import { describe, expect, it } from "vitest";
import type { ApiKeyPrincipal, UserPrincipal } from "../auth/principal";
import { buildCatalog, canWriteType } from "./catalog";
import { buildFieldSet, type CustomFieldRow } from "./fields";
import { contactType } from "./types/contact";
import { registeredTypes } from "./registry";

const row = (key: string, extra: Partial<CustomFieldRow> = {}): CustomFieldRow => ({
  id: "00000000-0000-4000-8000-000000000001",
  entityType: "contact",
  key,
  label: key,
  description: null,
  type: "text",
  options: [],
  validation: {},
  isRequired: false,
  isFilterable: true,
  isSearchable: false,
  isVisibleInTable: false,
  isArchived: false,
  groupId: null,
  displayOrder: 0,
  createdBy: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
});

describe("record type definitions", () => {
  it("have one primary field, unique keys and a sortable default sort", () => {
    for (const definition of registeredTypes()) {
      const keys = definition.fields.map((field) => field.key);
      expect(new Set(keys).size, definition.type).toBe(keys.length);
      expect(
        definition.fields.filter((field) => field.primary),
        definition.type,
      ).toHaveLength(1);
      const set = buildFieldSet(definition, []);
      expect(set.byKey.get(definition.defaultSort.field)?.sortable, definition.type).toBe(true);
      for (const key of ["ownerId", "teamId", "createdAt", "updatedAt", "createdBy", "updatedBy"]) {
        expect(set.byKey.has(key), `${definition.type}.${key}`).toBe(true);
      }
    }
  });
});

describe("field catalog", () => {
  const set = buildFieldSet(
    contactType,
    [
      row("region", {
        type: "select",
        isVisibleInTable: true,
        options: [{ value: "n", label: "N", color: "gray", archived: false }],
      }),
      row("notes_long", { type: "textarea", isFilterable: false }),
      row("retired", { isArchived: true }),
    ],
    "CHF",
  );

  it("lists core fields and active custom fields with their properties", () => {
    const catalog = buildCatalog(set, [], () => true);
    const keys = catalog.fields.map((field) => field.key);
    expect(keys[0]).toBe("name");
    expect(keys).toContain("custom.region");
    expect(keys).not.toContain("custom.retired");
    const byKey = new Map(catalog.fields.map((field) => [field.key, field]));
    expect(byKey.get("name")).toMatchObject({
      primary: true,
      defaultVisible: true,
      writable: false,
      sortable: true,
    });
    expect(byKey.get("email")).toMatchObject({
      kind: "email",
      editable: true,
      writable: true,
      source: "core",
    });
    expect(byKey.get("organizationId")).toMatchObject({
      kind: "relation",
      relation: "organization",
      editable: false,
    });
    expect(byKey.get("tags")).toMatchObject({ kind: "tags", sortable: false });
    expect(byKey.get("createdBy")).toMatchObject({ kind: "actor", writable: false });
    expect(byKey.get("custom.region")).toMatchObject({
      source: "custom",
      kind: "select",
      defaultVisible: true,
      sortable: true,
    });
    expect(byKey.get("custom.notes_long")).toMatchObject({ filterable: false, sortable: false });
    expect(byKey.get("emailStatus")?.options?.map((option) => option.value)).toEqual([
      "active",
      "unsubscribed",
      "bounced",
      "complained",
    ]);
  });

  it("marks fields writable only where the principal may change them", () => {
    const catalog = buildCatalog(set, [], (key) => key !== "email");
    const writable = new Map(catalog.fields.map((field) => [field.key, field.writable]));
    expect(writable.get("email")).toBe(false);
    expect(writable.get("phone")).toBe(true);
    expect(writable.get("custom.region")).toBe(true);
    expect(writable.get("updatedAt")).toBe(false);
  });

  it("knows who may write a type at all", () => {
    const user = (role: UserPrincipal["role"]): UserPrincipal => ({
      kind: "user",
      id: "u",
      role,
      name: "U",
      email: "u@example.org",
      teamIds: [],
      leadTeamIds: [],
    });
    const key = (scopes: ApiKeyPrincipal["scopes"]): ApiKeyPrincipal => ({
      kind: "api_key",
      id: "k",
      role: "member",
      name: "K",
      scopes,
    });
    expect(canWriteType(user("viewer"), contactType)).toBe(false);
    expect(canWriteType(user("member"), contactType)).toBe(true);
    expect(canWriteType(key(["contacts:read"]), contactType)).toBe(false);
    expect(canWriteType(key(["contacts:write"]), contactType)).toBe(true);
  });
});
