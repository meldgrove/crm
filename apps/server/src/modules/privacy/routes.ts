import { createRoute } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  eraseSchema,
  personalReportSchema,
  privacyExportSchema,
  privacyPreviewSchema,
  totalsSchema,
} from "@crm/shared/api/privacy";
import { ctx } from "../../http/context";
import { conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { anonymousTotals, eraseContact, exportContact, previewContact } from "./service";

const router = createRouter();
const tags = ["Contact privacy"];
const security = [{ session: [] }];

router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/{id}/privacy/preview",
    tags,
    security,
    summary: "Review a contact's data and what erasure affects (administrators)",
    request: { params: idParamSchema },
    responses: { 200: json(privacyPreviewSchema), ...errors },
  }),
  async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await previewContact(ctx(c), c.req.valid("param").id), 200);
  },
);
router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/{id}/privacy/export",
    tags,
    security,
    summary: "Download reviewed entries for one person (administrators)",
    request: { params: idParamSchema, body: jsonBody(privacyExportSchema) },
    responses: { 200: json(personalReportSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Disposition", 'attachment; filename="contact-data.json"');
    return c.json(await exportContact(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200);
  },
);
router.openapi(
  createRoute({
    method: "post",
    path: "/contacts/{id}/privacy/erase",
    tags,
    security,
    summary: "Permanently delete or anonymize after review (administrators)",
    request: { params: idParamSchema, body: jsonBody(eraseSchema) },
    responses: { 200: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    await eraseContact(ctx(c), c.req.valid("param").id, c.req.valid("json"));
    return c.json({ ok: true as const }, 200);
  },
);
router.openapi(
  createRoute({
    method: "get",
    path: "/privacy/totals",
    tags,
    security,
    summary: "Annual activity counts retained by anonymization (administrators)",
    responses: { 200: json(totalsSchema), ...errors },
  }),
  async (c) => c.json(await anonymousTotals(ctx(c)), 200),
);

export default router;
