import { z } from "zod";
import { RECORD_TYPES } from "../entities";
import { OPTION_COLORS } from "../custom-fields";
import { customFieldInputSchema } from "./records";

/**
 * Metadata of record types: field catalogs, custom fields, property groups,
 * field permissions and tags (`/metadata/*`, `/tags`).
 */

export const entityTypeParamSchema = z.object({ entityType: z.enum(RECORD_TYPES) });

/** A heading that groups custom fields on record pages and in Admin → Properties. */
export const propertyGroupSchema = z
  .object({
    id: z.uuid(),
    entityType: z.enum(RECORD_TYPES),
    name: z.string(),
    displayOrder: z.number().int(),
  })
  .meta({ id: "PropertyGroup" });
export type PropertyGroup = z.infer<typeof propertyGroupSchema>;

export const propertyGroupInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  displayOrder: z.number().int().min(0).max(100_000).optional(),
});
export type PropertyGroupInput = z.infer<typeof propertyGroupInputSchema>;
export const propertyGroupPatchSchema = propertyGroupInputSchema.partial();

/** New order of groups: ids in display order. */
export const orderInputSchema = z.object({ ids: z.array(z.uuid()).max(500) });

/**
 * Changes to a custom field. The key is permanent: sending a different key is
 * an error. Option values are permanent too (see docs/records.md).
 */
export const customFieldPatchSchema = customFieldInputSchema.partial();
export type CustomFieldPatch = z.infer<typeof customFieldPatchSchema>;

/** Where a custom field is used: shown before changing or archiving it. */
export const customFieldUsageSchema = z
  .object({
    /** Records holding a value, deleted records included. */
    recordCount: z.number().int(),
    /** Saved views whose filters, columns or sort use the field. */
    savedViews: z.number().int(),
    /** Dynamic segments whose filters use the field. */
    segments: z.number().int(),
    /** Forms that write answers into the field. */
    forms: z.number().int(),
  })
  .meta({ id: "CustomFieldUsage" });
export type CustomFieldUsage = z.infer<typeof customFieldUsageSchema>;

export const FIELD_PERMISSION_PRINCIPAL_TYPES = ["role", "team"] as const;

/** A role name (`member`, `manager`, …) or a team id. */
export const fieldPermissionPrincipalSchema = z.object({
  type: z.enum(FIELD_PERMISSION_PRINCIPAL_TYPES),
  id: z.string().min(1).max(100),
  /** The role or team name (responses only). */
  label: z.string().optional(),
});

/**
 * Who may change a field. Fields without an entry are writable by everyone
 * who may write the record; administrators may always change every field.
 */
export const fieldPermissionSchema = z
  .object({ fieldKey: z.string(), principals: z.array(fieldPermissionPrincipalSchema) })
  .meta({ id: "FieldPermission" });
export type FieldPermission = z.infer<typeof fieldPermissionSchema>;

/** Replaces the principals of one field; an empty list removes the restriction. */
export const fieldPermissionInputSchema = z.object({
  principals: z
    .array(z.object({ type: z.enum(FIELD_PERMISSION_PRINCIPAL_TYPES), id: z.string().min(1).max(100) }))
    .max(100),
});
export type FieldPermissionInput = z.infer<typeof fieldPermissionInputSchema>;

/** A tag. Records store tag names; `usageCount` counts active records of every type. */
export const tagSchema = z
  .object({ id: z.uuid(), name: z.string(), color: z.string(), usageCount: z.number().int() })
  .meta({ id: "Tag" });
export type Tag = z.infer<typeof tagSchema>;

export const tagInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  color: z.enum(OPTION_COLORS).optional(),
});
export type TagInput = z.infer<typeof tagInputSchema>;
export const tagPatchSchema = tagInputSchema.partial();

export const tagQuerySchema = z.object({ q: z.string().trim().max(100).optional() });
