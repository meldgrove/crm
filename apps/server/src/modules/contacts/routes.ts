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
  contactCreateSchema,
  contactMergeSchema,
  contactOrganizationInputSchema,
  contactOrganizationPatchSchema,
  contactPatchSchema,
  contactSchema,
  duplicatesResponseSchema,
} from "@crm/shared/api/contacts";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listRecords } from "../../records/listing";
import { exportRecords } from "../../records/export";
import {
  bulkContacts,
  createContact,
  deleteContact,
  getContact,
  restoreContact,
  updateContact,
} from "./service";
import { addOrganizationLink, updateOrganizationLink, removeOrganizationLink } from "./links";
import { findDuplicates } from "./duplicates";
import { mergeContacts } from "./merge";

/** REST routes of the contacts module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Contacts"];
const linkParams = idParamSchema.extend({ linkId: z.uuid() });

router.openapi(
  createRoute({
    method: "get",
    path: "/contacts",
    tags,
    summary: "List contacts: search, filters, sort, columns and pages",
    description:
      "`filter` is a JSON FilterState, `columns` comma-separated field keys (see `GET /metadata/contact/fields`).",
    security: authenticated,
    request: { query: recordListQuerySchema },
    responses: { 200: json(recordListSchema), ...errors },
  }),
  async (c) => c.json(await listRecords(ctx(c), "contact", c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts",
    tags,
    summary: "Create a contact",
    security: authenticated,
    request: { body: jsonBody(contactCreateSchema) },
    responses: { 200: json(contactSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createContact(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/contacts/duplicates",
    tags,
    summary: "Pairs of contacts that share an email address or have similar names",
    security: authenticated,
    responses: { 200: json(duplicatesResponseSchema), ...errors },
  }),
  async (c) => c.json(await findDuplicates(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/bulk",
    tags,
    summary: "Add or remove tags, set owner or team, or delete selected contacts",
    security: authenticated,
    request: { body: jsonBody(bulkActionSchema) },
    responses: { 200: json(bulkResultSchema), ...errors },
  }),
  async (c) => c.json(await bulkContacts(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/export",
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
    const file = await exportRecords(ctx(c), "contact", c.req.valid("json"));
    return c.body(file.csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
    });
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/merge",
    tags,
    summary: "Merge a duplicate contact into another",
    description:
      "The target keeps its values except the fields in `takeFromSource`; its empty fields are filled from the source. An inactive owner or archived team of the source is not taken (422 when asked for).",
    security: authenticated,
    request: { body: jsonBody(contactMergeSchema) },
    responses: { 200: json(contactSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await mergeContacts(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/contacts/{id}",
    tags,
    summary: "A contact",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(contactSchema), ...errors },
  }),
  async (c) => c.json(await getContact(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/contacts/{id}",
    tags,
    summary: "Change a contact; send `version` to detect concurrent edits",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(contactPatchSchema) },
    responses: { 200: json(contactSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateContact(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/contacts/{id}",
    tags,
    summary: "Delete a contact (it can be restored)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteContact(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/{id}/restore",
    tags,
    summary: "Restore a deleted contact",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(contactSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await restoreContact(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/{id}/organizations",
    tags,
    summary: "Link the contact to an organization",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(contactOrganizationInputSchema) },
    responses: { 200: json(contactSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await addOrganizationLink(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/contacts/{id}/organizations/{linkId}",
    tags,
    summary: "Change the role, dates or primary flag of an organization link",
    security: authenticated,
    request: { params: linkParams, body: jsonBody(contactOrganizationPatchSchema) },
    responses: { 200: json(contactSchema), ...errors },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid("param");
    return c.json(await updateOrganizationLink(ctx(c), id, linkId, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/contacts/{id}/organizations/{linkId}",
    tags,
    summary: "Remove an organization link",
    security: authenticated,
    request: { params: linkParams },
    responses: { 200: json(contactSchema), ...errors },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid("param");
    return c.json(await removeOrganizationLink(ctx(c), id, linkId), 200);
  },
);

export default router;
