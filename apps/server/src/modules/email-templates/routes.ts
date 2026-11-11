import { createRoute } from "@hono/zod-openapi";
import {
  emailPreviewInputSchema,
  emailPreviewSchema,
  emailTemplateCategoriesSchema,
  emailTemplateCreateSchema,
  emailTemplateListQuerySchema,
  emailTemplatePatchSchema,
  emailTemplateSchema,
} from "@crm/shared/api/email-templates";
import { idParamSchema, listResponseSchema, okSchema } from "@crm/shared/api/common";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  previewEmail,
  templateCategories,
  updateTemplate,
} from "./service";

/** REST routes of the email-templates module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Email templates"];

router.openapi(
  createRoute({
    method: "get",
    path: "/email-templates",
    tags,
    summary: "List the templates you can use",
    security: authenticated,
    request: { query: emailTemplateListQuerySchema },
    responses: { 200: json(listResponseSchema(emailTemplateSchema)), ...errors },
  }),
  async (c) => c.json(await listTemplates(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/email-templates/categories",
    tags,
    summary: "Categories in use",
    security: authenticated,
    responses: { 200: json(emailTemplateCategoriesSchema), ...errors },
  }),
  async (c) => c.json(await templateCategories(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-templates/preview",
    tags,
    summary: "Render a subject and body with merge fields",
    description:
      "Fills in merge fields for a contact you can read, or example values without `contactId`. The body is sanitized like a sent message.",
    security: authenticated,
    request: { body: jsonBody(emailPreviewInputSchema) },
    responses: { 200: json(emailPreviewSchema), ...errors },
  }),
  async (c) => c.json(await previewEmail(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-templates",
    tags,
    summary: "Create a template",
    security: authenticated,
    request: { body: jsonBody(emailTemplateCreateSchema) },
    responses: { 200: json(emailTemplateSchema), ...errors },
  }),
  async (c) => c.json(await createTemplate(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/email-templates/{id}",
    tags,
    summary: "One template",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(emailTemplateSchema), ...errors },
  }),
  async (c) => c.json(await getTemplate(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/email-templates/{id}",
    tags,
    summary: "Change a template (owner or manage access)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(emailTemplatePatchSchema) },
    responses: { 200: json(emailTemplateSchema), ...errors },
  }),
  async (c) => c.json(await updateTemplate(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/email-templates/{id}",
    tags,
    summary: "Delete a template (owner or manage access)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteTemplate(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

export default router;
