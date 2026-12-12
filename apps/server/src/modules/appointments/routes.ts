import { createRoute } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  archiveQuerySchema,
  appointmentListSchema,
  appointmentDetailSchema,
  meetingEntrySchema,
  meetingPreviewSchema,
  confirmedMeetingSchema,
  meetingReceiptSchema,
} from "@crm/shared/api/appointments";
import { createRouter, errors, conflictResponse, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listArchive, readArchive } from "./archive";
import { preview, confirm, retract } from "./service";

const router = createRouter();
const staff = { tags: ["Activities"], security: [{ session: [] }] };
router.use("/appointment-archive/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
router.use("/meeting-activities/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
router.openapi(
  createRoute({
    ...staff,
    method: "get",
    path: "/appointment-archive",
    summary: "List private archived appointments",
    request: { query: archiveQuerySchema },
    responses: { 200: json(appointmentListSchema), ...errors },
  }),
  async (c) => c.json(await listArchive(ctx(c), c.req.valid("query").after), 200),
);
router.openapi(
  createRoute({
    ...staff,
    method: "get",
    path: "/appointment-archive/{id}",
    summary: "Read one private archived appointment",
    request: { params: idParamSchema },
    responses: { 200: json(appointmentDetailSchema), ...errors },
  }),
  async (c) => c.json(await readArchive(ctx(c), c.req.valid("param").id), 200),
);
router.openapi(
  createRoute({
    ...staff,
    method: "post",
    path: "/meeting-activities/preview",
    summary: "Review one meeting entry, destination and audience",
    request: { body: jsonBody(meetingEntrySchema) },
    responses: { 200: json(meetingPreviewSchema), ...errors },
  }),
  async (c) => c.json(await preview(ctx(c), c.req.valid("json")), 200),
);
router.openapi(
  createRoute({
    ...staff,
    method: "post",
    path: "/meeting-activities/confirm",
    summary: "Confirm one reviewed contact activity",
    request: { body: jsonBody(confirmedMeetingSchema) },
    responses: { 200: json(meetingReceiptSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await confirm(ctx(c), c.req.valid("json")), 200),
);
router.openapi(
  createRoute({
    ...staff,
    method: "delete",
    path: "/meeting-activities/{id}",
    summary: "Retract a meeting entry",
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => c.json(await retract(ctx(c), c.req.valid("param").id), 200),
);
export default router;
