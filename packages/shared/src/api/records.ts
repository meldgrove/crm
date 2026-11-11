import { z } from "zod";
import { ACCESS_LEVELS } from "../roles";
import { CUSTOM_FIELD_TYPES, fieldOptionSchema } from "../custom-fields";
import { RECORD_TYPES } from "../entities";
import { actorSchema } from "./common";

/**
 * The generic record contract behind lists, filters, saved views, inline
 * editing and exports. Each record type publishes a field catalog; list rows
 * carry values keyed by field key.
 *
 * Field keys: core fields use their camelCase name (`email`, `ownerId`);
 * custom fields use `custom.<key>`.
 */
export const FIELD_KINDS = [
  ...CUSTOM_FIELD_TYPES,
  /** string[] of tag names */
  "tags",
  /** string[] of email addresses */
  "text_list",
  /** { id, label } of a user */
  "user",
  /** { id, label } of a team */
  "team",
  /** { id, label } of another record; `relation.entityType` names it */
  "relation",
  /** { kind, id, label } of who created/changed the record */
  "actor",
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const fieldDescriptorSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    kind: z.enum(FIELD_KINDS),
    source: z.enum(["core", "custom"]),
    description: z.string().nullable().optional(),
    /** Options of select and multi_select fields (core enums too). */
    options: z.array(fieldOptionSchema).optional(),
    /** The record type of a relation field, e.g. `organization`. */
    relation: z.string().optional(),
    /** For currency fields: the field holding the currency code, or a fixed code. */
    currency: z.string().optional(),
    filterable: z.boolean(),
    sortable: z.boolean(),
    /** Can be edited in a list cell. */
    editable: z.boolean(),
    /** The current principal may change it (field permissions). */
    writable: z.boolean(),
    required: z.boolean(),
    /** Shown as a list column by default. */
    defaultVisible: z.boolean(),
    /** Always shown first and never hidden (the record's name or title). */
    primary: z.boolean().optional(),
    groupId: z.string().nullable().optional(),
    archived: z.boolean().optional(),
  })
  .meta({ id: "FieldDescriptor" });
export type FieldDescriptor = z.infer<typeof fieldDescriptorSchema>;

export const fieldCatalogSchema = z
  .object({
    entityType: z.enum(RECORD_TYPES),
    fields: z.array(fieldDescriptorSchema),
    groups: z.array(z.object({ id: z.uuid(), name: z.string(), displayOrder: z.number().int() })),
  })
  .meta({ id: "FieldCatalog" });
export type FieldCatalog = z.infer<typeof fieldCatalogSchema>;

/** A reference to another record or a user/team, as list values carry it. */
export const refSchema = z.object({ id: z.string(), label: z.string() }).meta({ id: "Ref" });
export type Ref = z.infer<typeof refSchema>;

/** One list row: the requested field values, keyed by field key. */
export const recordRowSchema = z
  .object({
    id: z.uuid(),
    version: z.number().int(),
    access: z.enum(ACCESS_LEVELS),
    values: z.record(z.string(), z.unknown()),
  })
  .meta({ id: "RecordRow" });
export type RecordRow = z.infer<typeof recordRowSchema>;

export const recordListSchema = z
  .object({
    items: z.array(recordRowSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .meta({ id: "RecordList" });
export type RecordList = z.infer<typeof recordListSchema>;

/**
 * Query of `GET /<records>`: the shared list parameters plus the columns to
 * return (comma-separated field keys; default: the default columns).
 */
export const recordListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  sort: z.string().max(200).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  filter: z.string().max(20_000).optional(),
  columns: z.string().max(4000).optional(),
  /** Limit to these ids (comma-separated), e.g. for "export selected". */
  ids: z.string().max(40_000).optional(),
  /** Administrators only: `true` lists deleted records instead of active ones. */
  deleted: z.enum(["true", "false"]).optional(),
});
export type RecordListQuery = z.infer<typeof recordListQuerySchema>;

/** Fields every core record returns in its detail representation. */
export const recordMetaSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  access: z.enum(ACCESS_LEVELS),
  owner: refSchema.nullable(),
  team: refSchema.nullable(),
  tags: z.array(z.string()),
  customFields: z.record(z.string(), z.unknown()),
  createdBy: actorSchema,
  updatedBy: actorSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/** Bulk changes on selected records of one type. */
export const bulkActionSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(1000),
    action: z.discriminatedUnion("type", [
      z.object({
        type: z.literal("add_tags"),
        tags: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
      }),
      z.object({
        type: z.literal("remove_tags"),
        tags: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
      }),
      z.object({ type: z.literal("set_owner"), ownerId: z.uuid().nullable() }),
      z.object({ type: z.literal("set_team"), teamId: z.uuid().nullable() }),
      z.object({ type: z.literal("delete") }),
    ]),
  })
  .meta({ id: "BulkAction" });
export type BulkAction = z.infer<typeof bulkActionSchema>;

export const bulkResultSchema = z.object({
  updated: z.number().int(),
  /** Ids the principal could not change (no access, or not found). */
  skipped: z.array(z.uuid()),
});
export type BulkResult = z.infer<typeof bulkResultSchema>;

/** Custom field definitions and groups (Admin → Properties). */
export const customFieldInputSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(fieldOptionSchema).max(500).optional(),
  validation: z
    .object({
      min: z.number().optional(),
      max: z.number().optional(),
      maxLength: z.number().int().positive().optional(),
      pattern: z.string().max(500).optional(),
    })
    .optional(),
  isRequired: z.boolean().optional(),
  isFilterable: z.boolean().optional(),
  isSearchable: z.boolean().optional(),
  isVisibleInTable: z.boolean().optional(),
  groupId: z.uuid().nullable().optional(),
  displayOrder: z.number().int().optional(),
});
export type CustomFieldInput = z.infer<typeof customFieldInputSchema>;

/** Body of `POST /<records>/export`: the current list view, as CSV. */
export const exportRequestSchema = z.object({
  q: z.string().trim().max(200).optional(),
  filter: z.string().max(20_000).optional(),
  sort: z.string().max(200).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  /** Field keys in column order; default: the default columns. */
  columns: z.array(z.string().max(200)).max(200).optional(),
  /** Export only these records (selected rows). */
  ids: z.array(z.uuid()).max(10_000).optional(),
});
export type ExportRequest = z.infer<typeof exportRequestSchema>;

/** Exports are capped; a larger view must be narrowed first. */
export const EXPORT_ROW_LIMIT = 10_000;
