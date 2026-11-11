import { queryOptions } from "@tanstack/react-query";
import type { CustomFieldDefinition } from "@crm/shared/custom-fields";
import type { CustomFieldEntity } from "@crm/shared/entities";
import type { CustomFieldUsage, FieldPermission, PropertyGroup } from "@crm/shared/api/metadata";
import { api } from "@/lib/api";
import { itemsOf } from "@/lib/records";

/** Query keys start with `metadata`, so changes also refresh field catalogs. */
export const propertyKeys = {
  entity: (type: CustomFieldEntity) => ["metadata", type] as const,
  fields: (type: CustomFieldEntity) => ["metadata", type, "custom-fields"] as const,
  groups: (type: CustomFieldEntity) => ["metadata", type, "groups"] as const,
  permissions: (type: CustomFieldEntity) => ["metadata", type, "field-permissions"] as const,
  usage: (id: string) => ["metadata", "usage", id] as const,
};

export const customFieldsQuery = (type: CustomFieldEntity) =>
  queryOptions({
    queryKey: propertyKeys.fields(type),
    queryFn: async ({ signal }) =>
      itemsOf<CustomFieldDefinition>(
        await api.get(`/metadata/${type}/custom-fields`, undefined, signal),
        "fields",
      ),
  });

export const groupsQuery = (type: CustomFieldEntity) =>
  queryOptions({
    queryKey: propertyKeys.groups(type),
    queryFn: async ({ signal }) =>
      itemsOf<PropertyGroup>(await api.get(`/metadata/${type}/groups`, undefined, signal), "groups"),
  });

export const fieldPermissionsQuery = (type: CustomFieldEntity) =>
  queryOptions({
    queryKey: propertyKeys.permissions(type),
    queryFn: async ({ signal }) =>
      itemsOf<FieldPermission>(
        await api.get(`/metadata/${type}/field-permissions`, undefined, signal),
        "permissions",
      ),
  });

export const usageQuery = (id: string) =>
  queryOptions({
    queryKey: propertyKeys.usage(id),
    queryFn: ({ signal }) =>
      api.get<CustomFieldUsage>(`/metadata/custom-fields/${id}/usage`, undefined, signal),
    staleTime: 10_000,
  });

const FOLD: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/** A key from a label: `Member since` → `member_since` (lowercase letters, digits, _). */
export function keyFromLabel(label: string): string {
  const key = label
    .toLowerCase()
    .replace(/[äöüß]/g, (char) => FOLD[char] ?? char)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  if (!key) return "";
  return /^[a-z]/.test(key) ? key : `f_${key}`.slice(0, 64);
}

/** An option value from its label (letters, digits, - and _). */
export function optionValueFromLabel(label: string): string {
  return keyFromLabel(label).replace(/^f_/, "").slice(0, 100);
}

/**
 * Display orders for `ordered` that keep the slots these fields already
 * use, so fields of other groups keep their places.
 */
export function reorderedDisplayOrders(ordered: { id: string; displayOrder: number }[]): Map<string, number> {
  const slots = ordered.map((field) => field.displayOrder).sort((a, b) => a - b);
  const unique = new Set(slots).size === slots.length;
  const base = slots[0] ?? 0;
  return new Map(ordered.map((field, index) => [field.id, unique ? slots[index]! : base + index]));
}
