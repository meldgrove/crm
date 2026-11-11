import { createRoute, z } from "@hono/zod-openapi";
import { RECORD_TYPES } from "@crm/shared/entities";
import { customFieldDefinitionSchema } from "@crm/shared/custom-fields";
import { customFieldInputSchema, fieldCatalogSchema } from "@crm/shared/api/records";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  customFieldPatchSchema,
  customFieldUsageSchema,
  fieldPermissionInputSchema,
  fieldPermissionSchema,
  orderInputSchema,
  propertyGroupInputSchema,
  propertyGroupPatchSchema,
  propertyGroupSchema,
  tagInputSchema,
  tagPatchSchema,
  tagQuerySchema,
  tagSchema,
} from "@crm/shared/api/metadata";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { fieldCatalog } from "../../records/catalog";
import {
  createCustomField,
  createGroup,
  customFieldUsage,
  deleteGroup,
  listCustomFields,
  listGroups,
  reorderGroups,
  setCustomFieldArchived,
  updateCustomField,
  updateGroup,
} from "./service";
import { listFieldPermissions, setFieldPermissions } from "./permissions";
import { createTag, deleteTag, listTags, updateTag } from "./tags";

/** REST routes of the metadata module (field catalogs, custom fields, groups, field permissions, tags). */
const router = createRouter();

const entityParams = z.object({ entityType: z.enum(RECORD_TYPES) });
const tags = ["Metadata"];

router.openapi(
  createRoute({
    method: "get",
    path: "/metadata/{entityType}/fields",
    tags,
    summary: "The field catalog of a record type: core and active custom fields, with what you may change",
    security: authenticated,
    request: { params: entityParams },
    responses: { 200: json(fieldCatalogSchema), ...errors },
  }),
  async (c) => c.json(await fieldCatalog(ctx(c), c.req.valid("param").entityType), 200),
);

// ── Custom fields (administrators) ─────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/metadata/{entityType}/custom-fields",
    tags,
    summary: "Custom fields of a record type, archived ones included (administrators)",
    security: authenticated,
    request: { params: entityParams },
    responses: { 200: json(z.array(customFieldDefinitionSchema)), ...errors },
  }),
  async (c) => c.json(await listCustomFields(ctx(c), c.req.valid("param").entityType), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/metadata/{entityType}/custom-fields",
    tags,
    summary: "Add a custom field (administrators)",
    security: authenticated,
    request: { params: entityParams, body: jsonBody(customFieldInputSchema) },
    responses: { 200: json(customFieldDefinitionSchema), ...errors, ...conflictResponse },
  }),
  async (c) =>
    c.json(await createCustomField(ctx(c), c.req.valid("param").entityType, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/metadata/custom-fields/{id}",
    tags,
    summary: "Change a custom field (administrators). The key and saved option values are permanent.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(customFieldPatchSchema) },
    responses: { 200: json(customFieldDefinitionSchema), ...errors },
  }),
  async (c) => c.json(await updateCustomField(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/metadata/custom-fields/{id}/archive",
    tags,
    summary: "Archive a custom field: hidden from forms and lists, values kept (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(customFieldDefinitionSchema), ...errors },
  }),
  async (c) => c.json(await setCustomFieldArchived(ctx(c), c.req.valid("param").id, true), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/metadata/custom-fields/{id}/unarchive",
    tags,
    summary: "Restore an archived custom field (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(customFieldDefinitionSchema), ...errors },
  }),
  async (c) => c.json(await setCustomFieldArchived(ctx(c), c.req.valid("param").id, false), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/metadata/custom-fields/{id}/usage",
    tags,
    summary:
      "Where a custom field is used: records with a value, saved views, segments, forms (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(customFieldUsageSchema), ...errors },
  }),
  async (c) => c.json(await customFieldUsage(ctx(c), c.req.valid("param").id), 200),
);

// ── Groups ───────────────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/metadata/{entityType}/groups",
    tags,
    summary: "Property groups of a record type",
    security: authenticated,
    request: { params: entityParams },
    responses: { 200: json(z.array(propertyGroupSchema)), ...errors },
  }),
  async (c) => c.json(await listGroups(ctx(c), c.req.valid("param").entityType), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/metadata/{entityType}/groups",
    tags,
    summary: "Add a property group (administrators)",
    security: authenticated,
    request: { params: entityParams, body: jsonBody(propertyGroupInputSchema) },
    responses: { 200: json(propertyGroupSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createGroup(ctx(c), c.req.valid("param").entityType, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/metadata/{entityType}/groups/order",
    tags,
    summary: "Reorder property groups (administrators)",
    security: authenticated,
    request: { params: entityParams, body: jsonBody(orderInputSchema) },
    responses: { 200: json(z.array(propertyGroupSchema)), ...errors },
  }),
  async (c) =>
    c.json(await reorderGroups(ctx(c), c.req.valid("param").entityType, c.req.valid("json").ids), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/metadata/groups/{id}",
    tags,
    summary: "Rename or move a property group (administrators)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(propertyGroupPatchSchema) },
    responses: { 200: json(propertyGroupSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateGroup(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/metadata/groups/{id}",
    tags,
    summary: "Delete a property group; its fields stay, without group (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteGroup(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

// ── Field permissions (administrators) ─────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/metadata/{entityType}/field-permissions",
    tags,
    summary: "Fields only some roles and teams may change (administrators)",
    security: authenticated,
    request: { params: entityParams },
    responses: { 200: json(z.array(fieldPermissionSchema)), ...errors },
  }),
  async (c) => c.json(await listFieldPermissions(ctx(c), c.req.valid("param").entityType), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/metadata/{entityType}/field-permissions/{fieldKey}",
    tags,
    summary: "Set who may change a field; an empty list lifts the restriction (administrators)",
    security: authenticated,
    request: {
      params: entityParams.extend({ fieldKey: z.string().min(1).max(200) }),
      body: jsonBody(fieldPermissionInputSchema),
    },
    responses: { 200: json(fieldPermissionSchema), ...errors },
  }),
  async (c) => {
    const { entityType, fieldKey } = c.req.valid("param");
    return c.json(await setFieldPermissions(ctx(c), entityType, fieldKey, c.req.valid("json")), 200);
  },
);

// ── Tags ─────────────────────────────────────────────────────────────────

const tagTags = ["Tags"];

router.openapi(
  createRoute({
    method: "get",
    path: "/tags",
    tags: tagTags,
    summary: "Tags, optionally those whose name contains q",
    security: authenticated,
    request: { query: tagQuerySchema },
    responses: { 200: json(z.array(tagSchema)), ...errors },
  }),
  async (c) => c.json(await listTags(ctx(c), c.req.valid("query").q), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/tags",
    tags: tagTags,
    summary: "Add a tag (administrators)",
    security: authenticated,
    request: { body: jsonBody(tagInputSchema) },
    responses: { 200: json(tagSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createTag(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/tags/{id}",
    tags: tagTags,
    summary: "Rename or recolor a tag; a rename changes every record (administrators)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(tagPatchSchema) },
    responses: { 200: json(tagSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateTag(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/tags/{id}",
    tags: tagTags,
    summary: "Delete a tag and remove it from every record (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteTag(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

export default router;
