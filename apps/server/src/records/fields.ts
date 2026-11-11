import { asc, eq } from "drizzle-orm";
import type { FieldKind } from "@crm/shared/api/records";
import type { FieldOption } from "@crm/shared/custom-fields";
import type { DbOrTx } from "../db/client";
import { customFieldDefinitions } from "../db/schema";
import type { CoreFieldDefinition, RecordTypeDefinition } from "./definition";

export type CustomFieldRow = typeof customFieldDefinitions.$inferSelect;

export const CUSTOM_PREFIX = "custom.";

/** `custom.<key>` for a custom field key. */
export const customKey = (key: string) => `${CUSTOM_PREFIX}${key}`;

/** The custom field key of `custom.<key>`, or null for core keys. */
export function customKeyOf(fieldKey: string): string | null {
  return fieldKey.startsWith(CUSTOM_PREFIX) ? fieldKey.slice(CUSTOM_PREFIX.length) : null;
}

/** A core or custom field of a record type, with what lists and filters need. */
export type ResolvedField = {
  key: string;
  label: string;
  kind: FieldKind;
  source: "core" | "custom";
  description: string | null;
  options?: FieldOption[];
  relation?: string;
  currency?: string;
  filterable: boolean;
  sortable: boolean;
  /** Can be edited in a list cell. */
  editable: boolean;
  /** Part of the write API (field permissions apply). */
  input: boolean;
  required: boolean;
  defaultVisible: boolean;
  primary: boolean;
  groupId: string | null;
  archived: boolean;
  core?: CoreFieldDefinition;
  custom?: CustomFieldRow;
};

/** The fields of a record type: core fields, then custom fields (archived ones included). */
export type FieldSet = {
  definition: RecordTypeDefinition;
  fields: ResolvedField[];
  byKey: Map<string, ResolvedField>;
  primary: ResolvedField;
};

const UNSORTABLE: readonly FieldKind[] = ["textarea", "multi_select", "tags", "text_list"];

function coreField(field: CoreFieldDefinition): ResolvedField {
  return {
    key: field.key,
    label: field.label,
    kind: field.kind,
    source: "core",
    description: field.description ?? null,
    options: "options" in field ? field.options : undefined,
    relation: field.kind === "relation" ? field.relation.entityType : undefined,
    currency: "currency" in field ? field.currency : undefined,
    filterable: field.filterable ?? true,
    sortable: field.sortable ?? !UNSORTABLE.includes(field.kind),
    editable: field.editable ?? false,
    input: field.input ?? field.editable ?? false,
    required: field.required ?? false,
    defaultVisible: field.defaultVisible ?? field.primary ?? false,
    primary: field.primary ?? false,
    groupId: null,
    archived: false,
    core: field,
  };
}

function customField(row: CustomFieldRow, currency: string): ResolvedField {
  return {
    key: customKey(row.key),
    label: row.label,
    kind: row.type,
    source: "custom",
    description: row.description,
    options: row.type === "select" || row.type === "multi_select" ? row.options : undefined,
    currency: row.type === "currency" ? currency : undefined,
    filterable: row.isFilterable,
    sortable: !UNSORTABLE.includes(row.type),
    editable: true,
    input: true,
    required: row.isRequired,
    defaultVisible: row.isVisibleInTable,
    primary: false,
    groupId: row.groupId,
    archived: row.isArchived,
    custom: row,
  };
}

/** Builds the field set from the type definition and its custom field definitions (pure). */
export function buildFieldSet(
  definition: RecordTypeDefinition,
  customDefinitions: CustomFieldRow[],
  currency = "EUR",
): FieldSet {
  const fields = [
    ...definition.fields.map(coreField),
    ...(definition.customFields ? customDefinitions.map((row) => customField(row, currency)) : []),
  ];
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const primary = fields.find((field) => field.primary) ?? fields[0]!;
  return { definition, fields, byKey, primary };
}

/** Custom field definitions of a type in display order, archived ones included. */
export async function loadCustomDefinitions(db: DbOrTx, entityType: string): Promise<CustomFieldRow[]> {
  return db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.entityType, entityType))
    .orderBy(asc(customFieldDefinitions.displayOrder), asc(customFieldDefinitions.label));
}

export async function loadFieldSet(
  db: DbOrTx,
  definition: RecordTypeDefinition,
  currency?: string,
): Promise<FieldSet> {
  const custom = definition.customFields ? await loadCustomDefinitions(db, definition.type) : [];
  const set = buildFieldSet(definition, custom, currency);
  for (const field of set.fields) {
    if (field.core && "loadOptions" in field.core && field.core.loadOptions) {
      field.options = await field.core.loadOptions(db);
    }
  }
  return set;
}
