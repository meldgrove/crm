import { createRoute, z } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  contactSubmissionListSchema,
  contactSubmissionsQuerySchema,
  formCreateSchema,
  formListQuerySchema,
  formListSchema,
  formPatchSchema,
  formSchema,
  formSubmissionDetailSchema,
  submissionExportSchema,
  submissionListQuerySchema,
  submissionListSchema,
} from "@crm/shared/api/forms";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  changeStatus,
  createForm,
  deleteForm,
  duplicateForm,
  getForm,
  listForms,
  updateForm,
} from "./service";
import {
  contactSubmissions,
  deleteSubmission,
  exportSubmissions,
  getSubmission,
  listSubmissions,
} from "./submissions";

/** REST routes of the forms module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Forms"];

router.openapi(
  createRoute({
    method: "get",
    path: "/forms",
    tags,
    summary: "List the forms you can read, with submission counts",
    security: authenticated,
    request: { query: formListQuerySchema },
    responses: { 200: json(formListSchema), ...errors },
  }),
  async (c) => c.json(await listForms(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/forms",
    tags,
    summary: "Create a form (a draft)",
    description:
      "Questions without `id` (and options without `value`) get one. In contact mode, `contactMapping` must map a required email question to `email`.",
    security: authenticated,
    request: { body: jsonBody(formCreateSchema) },
    responses: { 200: json(formSchema), ...errors },
  }),
  async (c) => c.json(await createForm(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/forms/{id}",
    tags,
    summary: "A form with its questions and settings",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(formSchema), ...errors },
  }),
  async (c) => c.json(await getForm(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/forms/{id}",
    tags,
    summary: "Change a form",
    description:
      "`fields` replaces the questions: send every question that stays, with its `id`. Removed questions keep their earlier answers (`removedFields`); a question with answers keeps its type. Owner and team changes need manage access.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(formPatchSchema) },
    responses: { 200: json(formSchema), ...errors },
  }),
  async (c) => c.json(await updateForm(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/forms/{id}",
    tags,
    summary: "Delete a form (its public page disappears; needs manage access)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteForm(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

const statusRoutes = [
  { action: "publish", summary: "Publish a draft: its public page starts accepting responses" },
  { action: "close", summary: "Close a published form: the page stops accepting responses" },
  { action: "reopen", summary: "Reopen a closed form" },
] as const;

for (const { action, summary } of statusRoutes) {
  router.openapi(
    createRoute({
      method: "post",
      path: `/forms/{id}/${action}`,
      tags,
      summary,
      security: authenticated,
      request: { params: idParamSchema },
      responses: { 200: json(formSchema), ...errors, ...conflictResponse },
    }),
    async (c) => c.json(await changeStatus(ctx(c), c.req.valid("param").id, action), 200),
  );
}

router.openapi(
  createRoute({
    method: "post",
    path: "/forms/{id}/duplicate",
    tags,
    summary: "Copy a form as a new draft",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(formSchema), ...errors },
  }),
  async (c) => c.json(await duplicateForm(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/forms/{id}/submissions",
    tags,
    summary: "Submissions of a form, newest first",
    security: authenticated,
    request: { params: idParamSchema, query: submissionListQuerySchema },
    responses: { 200: json(submissionListSchema), ...errors },
  }),
  async (c) => c.json(await listSubmissions(ctx(c), c.req.valid("param").id, c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/forms/{id}/submissions/export",
    tags,
    summary: "Export submissions as CSV (at most 10,000 rows)",
    description:
      "One column per question, removed questions included, plus the contact, a link to it and the outcome.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(submissionExportSchema) },
    responses: {
      200: { description: "CSV file", content: { "text/csv": { schema: z.string() } } },
      ...errors,
    },
  }),
  async (c) => {
    const file = await exportSubmissions(ctx(c), c.req.valid("param").id, c.req.valid("json"));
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
    path: "/submissions",
    tags,
    summary: "A contact's form submissions (forms you can read)",
    security: authenticated,
    request: { query: contactSubmissionsQuerySchema },
    responses: { 200: json(contactSubmissionListSchema), ...errors },
  }),
  async (c) => c.json(await contactSubmissions(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/submissions/{id}",
    tags,
    summary: "A submission with the questions its answers refer to",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(formSubmissionDetailSchema), ...errors },
  }),
  async (c) => {
    c.header("cache-control", "private, no-store");
    return c.json(await getSubmission(ctx(c), c.req.valid("param").id), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/submissions/{id}",
    tags,
    summary: "Delete a submission and its answers (needs manage access to the form)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteSubmission(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

export default router;
