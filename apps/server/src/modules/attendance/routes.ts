import { createRoute } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import {
  reopenSchema,
  attendanceSettingSchema,
  attendanceSettingsSchema,
  reviewPageSchema,
  reviewDecisionSchema,
  reviewQuerySchema,
} from "@crm/shared/api/attendance";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import { getDb } from "../../db/client";
import { ctx } from "../../http/context";
import { createRouter, json, jsonBody, errors, conflictResponse } from "../../http/openapi";
import { reopen, apply, decide, reviewPage, settings } from "./service";
import { webhook } from "./zoom";

const router = createRouter();
const tags = ["Attendance"];
const security = [{ session: [] }];
router.openapi(
  createRoute({
    method: "get",
    path: "/attendance/settings",
    tags,
    security,
    summary: "Attendance sources and occurrence approvals (administrators)",
    responses: { 200: json(attendanceSettingsSchema), ...errors },
  }),
  async (c) => c.json(await settings(ctx(c)), 200),
);
router.openapi(
  createRoute({
    method: "put",
    path: "/attendance/settings",
    tags,
    security,
    summary: "Configure an attendance source or approve one occurrence",
    request: { body: jsonBody(attendanceSettingSchema) },
    responses: { 200: json(attendanceSettingsSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await apply(ctx(c), c.req.valid("json")), 200),
);
router.openapi(
  createRoute({
    method: "get",
    path: "/attendance/review",
    tags,
    security,
    summary: "Unresolved attendance for one occurrence (administrators)",
    request: { query: reviewQuerySchema },
    responses: { 200: json(reviewPageSchema), ...errors },
  }),
  async (c) => c.json(await reviewPage(ctx(c), c.req.valid("query")), 200),
);
router.openapi(
  createRoute({
    method: "post",
    path: "/attendance/review/{id}",
    tags,
    security,
    summary: "Link, create or dismiss one pending match",
    request: { params: idParamSchema, body: jsonBody(reviewDecisionSchema) },
    responses: { 200: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await decide(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/attendance/occurrences/{id}/reopen",
    tags,
    security,
    summary: "Remove one contact's link and return it to private review",
    request: { params: idParamSchema, body: jsonBody(reopenSchema) },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => c.json(await reopen(ctx(c), c.req.valid("param").id, c.req.valid("json").contactId), 200),
);

// Read the exact signed bytes. This path accepts neither a CRM cookie nor an API key as proof.
router.post("/attendance/zoom", bodyLimit({ maxSize: 65536 }), async (c) =>
  c.json(
    await webhook(
      getDb(),
      await c.req.text(),
      c.req.header("x-zm-request-timestamp") ?? "",
      c.req.header("x-zm-signature") ?? "",
    ),
  ),
);
export default router;
