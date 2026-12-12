import { createRoute, z } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  bulkActionSchema,
  bulkResultSchema,
  exportRequestSchema,
  recordListQuerySchema,
  recordListSchema,
} from "@crm/shared/api/records";
import {
  organizationDuplicatesSchema,
  organizationMergeSchema,
  organizationPairSchema,
  organizationPreviewSchema,
  organizationChildrenSchema,
  organizationContactInputSchema,
  organizationContactListQuerySchema,
  organizationContactListSchema,
  organizationContactPatchSchema,
  organizationContactSchema,
  organizationCreateSchema,
  organizationPatchSchema,
  organizationSchema,
  similarOrganizationsQuerySchema,
  similarOrganizationsSchema,
} from "@crm/shared/api/organizations";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listRecords } from "../../records/listing";
import { exportRecords } from "../../records/export";
import {
  bulkOrganizations,
  createOrganization,
  deleteOrganization,
  getOrganization,
  restoreOrganization,
  updateOrganization,
} from "./service";
import {
  addOrganizationContact,
  listOrganizationContacts,
  removeOrganizationContact,
  updateOrganizationContact,
} from "./links";
import { listChildren } from "./hierarchy";
import { mergeOrganizations, previewOrganizationMerge } from "./merge";
import { findSimilarOrganizations, organizationDuplicates } from "./similar";

/** REST routes of the organizations module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Organizations"];
const linkParams = idParamSchema.extend({ linkId: z.uuid() });

router.openapi(
  createRoute({
    method: "get",
    path: "/organizations/duplicates",
    tags,
    summary: "Up to 100 readable organization pairs with a matching name or domain",
    security: authenticated,
    responses: { 200: json(organizationDuplicatesSchema), ...errors },
  }),
  async (c) => c.json(await organizationDuplicates(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations/merge/preview",
    tags,
    summary: "Review the organizations and links to merge",
    security: authenticated,
    request: { body: jsonBody(organizationPairSchema) },
    responses: { 200: json(organizationPreviewSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await previewOrganizationMerge(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations/merge",
    tags,
    summary: "Merge organizations after review",
    security: authenticated,
    request: { body: jsonBody(organizationMergeSchema) },
    responses: { 200: json(organizationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await mergeOrganizations(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/organizations",
    tags,
    summary: "List organizations: search, filters, sort, columns and pages",
    description:
      "`filter` is a JSON FilterState, `columns` comma-separated field keys (see `GET /metadata/organization/fields`).",
    security: authenticated,
    request: { query: recordListQuerySchema },
    responses: { 200: json(recordListSchema), ...errors },
  }),
  async (c) => c.json(await listRecords(ctx(c), "organization", c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations",
    tags,
    summary: "Create an organization",
    security: authenticated,
    request: { body: jsonBody(organizationCreateSchema) },
    responses: { 200: json(organizationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createOrganization(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/organizations/similar",
    tags,
    summary: "Organizations that may be the same as a new one",
    description:
      "Organizations you can read with a similar name (legal forms and punctuation ignored), or whose website or email domain matches the domain of `website` or `email`. At most 10, strongest first.",
    security: authenticated,
    request: { query: similarOrganizationsQuerySchema },
    responses: { 200: json(similarOrganizationsSchema), ...errors },
  }),
  async (c) => c.json(await findSimilarOrganizations(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations/bulk",
    tags,
    summary: "Add or remove tags, set owner or team, or delete selected organizations",
    security: authenticated,
    request: { body: jsonBody(bulkActionSchema) },
    responses: { 200: json(bulkResultSchema), ...errors },
  }),
  async (c) => c.json(await bulkOrganizations(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations/export",
    tags,
    summary: "Export the list as CSV (at most 10,000 rows)",
    security: authenticated,
    request: { body: jsonBody(exportRequestSchema) },
    responses: {
      200: { description: "CSV file", content: { "text/csv": { schema: z.string() } } },
      ...errors,
    },
  }),
  async (c) => {
    const file = await exportRecords(ctx(c), "organization", c.req.valid("json"));
    return c.body(file.csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
    });
  },
);

router.openapi(
  createRoute({
    method: "get",
    path: "/organizations/{id}",
    tags,
    summary: "An organization",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(organizationSchema), ...errors },
  }),
  async (c) => c.json(await getOrganization(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/organizations/{id}",
    tags,
    summary: "Change an organization; send `version` to detect concurrent edits",
    description:
      "A `parentId` that would make the organization its own ancestor answers 409 with a field error on `parentId`.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(organizationPatchSchema) },
    responses: { 200: json(organizationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateOrganization(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/organizations/{id}",
    tags,
    summary: "Delete an organization (it can be restored)",
    description:
      "Contact links and child organizations stay; children keep the deleted organization as their parent until it is restored.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteOrganization(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations/{id}/restore",
    tags,
    summary: "Restore a deleted organization",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(organizationSchema), ...errors },
  }),
  async (c) => c.json(await restoreOrganization(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/organizations/{id}/children",
    tags,
    summary: "Child organizations you can read (at most 500, by name)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(organizationChildrenSchema), ...errors },
  }),
  async (c) => c.json(await listChildren(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/organizations/{id}/contacts",
    tags,
    summary: "Linked contacts you can read, with role, primary flag and dates",
    description:
      "Contacts whose primary organization this is come first, then by name. API keys need `contacts:read` too.",
    security: authenticated,
    request: { params: idParamSchema, query: organizationContactListQuerySchema },
    responses: { 200: json(organizationContactListSchema), ...errors },
  }),
  async (c) =>
    c.json(await listOrganizationContacts(ctx(c), c.req.valid("param").id, c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/organizations/{id}/contacts",
    tags,
    summary: "Link a contact to the organization",
    description:
      "Needs write access to the organization and read access to the contact (API keys: `organizations:write` and `contacts:read`). With `isPrimary`, the organization becomes the contact's primary one; a contact's first link is primary by default.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(organizationContactInputSchema) },
    responses: { 200: json(organizationContactSchema), ...errors, ...conflictResponse },
  }),
  async (c) =>
    c.json(await addOrganizationContact(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/organizations/{id}/contacts/{linkId}",
    tags,
    summary: "Change the role, dates or primary flag of a contact link",
    security: authenticated,
    request: { params: linkParams, body: jsonBody(organizationContactPatchSchema) },
    responses: { 200: json(organizationContactSchema), ...errors },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid("param");
    return c.json(await updateOrganizationContact(ctx(c), id, linkId, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/organizations/{id}/contacts/{linkId}",
    tags,
    summary: "Remove a contact link",
    description:
      "When it was the contact's primary organization, the contact's oldest other link becomes primary.",
    security: authenticated,
    request: { params: linkParams },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid("param");
    await removeOrganizationContact(ctx(c), id, linkId);
    return c.json({ ok: true as const }, 200);
  },
);

export default router;
