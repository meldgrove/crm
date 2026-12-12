import { createRoute } from "@hono/zod-openapi";
import { okSchema } from "@crm/shared/api/common";
import {
  followUpRecord,
  myFollowUpsSchema,
  recordFollowUpSchema,
  saveFollowUpSchema,
} from "@crm/shared/api/follow-ups";
import { ctx } from "../../http/context";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { myFollowUps, readFollowUp, saveFollowUp } from "./service";

const router = createRouter();
const tags = ["Follow-ups"];
const path = "/follow-ups/{entityType}/{entityId}";
router.openapi(
  createRoute({
    method: "get",
    path: "/follow-ups",
    tags,
    security: [{ session: [] }],
    summary: "List follow-ups on records you own",
    responses: { 200: json(myFollowUpsSchema), ...errors },
  }),
  async (c) => c.json(await myFollowUps(ctx(c)), 200),
);
router.openapi(
  createRoute({
    method: "get",
    path,
    tags,
    security: authenticated,
    summary: "Read the record’s next action",
    request: { params: followUpRecord },
    responses: { 200: json(recordFollowUpSchema), ...errors },
  }),
  async (c) => c.json(await readFollowUp(ctx(c), c.req.valid("param")), 200),
);
router.openapi(
  createRoute({
    method: "put",
    path,
    tags,
    security: authenticated,
    summary: "Set, reschedule or complete the record’s next action",
    request: { params: followUpRecord, body: jsonBody(saveFollowUpSchema) },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await saveFollowUp(ctx(c), c.req.valid("param"), c.req.valid("json"));
    return c.json({ ok: true as const }, 200);
  },
);
export default router;
