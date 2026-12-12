import { createRoute } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  activityInputSchema,
  activityPatchSchema,
  activitySchema,
  timelineQuerySchema,
  timelineSchema,
} from "@crm/shared/api/activities";
import { createRouter, errors, json, jsonBody, authenticated } from "../../http/openapi";
import { ctx } from "../../http/context";
import { createActivity, deleteActivity, listTimeline, updateActivity } from "./service";

/** REST routes of the activities module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Activities"];

router.openapi(
  createRoute({
    method: "get",
    path: "/activities",
    tags,
    summary: "A record's timeline",
    description:
      "Newest first, 30 per page; pass `nextCursor` as `cursor` for the next page. Needs read access to the record (404 otherwise); API keys need `activities:read`. `types` filters by type (comma-separated). For organizations, `include=contacts` adds the entries of linked contacts you can read, with `entityLabel` naming the contact. Attendance appears only for signed-in people on the contact itself, subject to the approved occurrence audience. Entries linked to an event, form or mailing show only when you can read that record too.",
    security: authenticated,
    request: { query: timelineQuerySchema },
    responses: { 200: json(timelineSchema), ...errors },
  }),
  async (c) => c.json(await listTimeline(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/activities",
    tags,
    summary: "Add a note or call to a record",
    description:
      "Needs write access to the record; API keys need `activities:write`. A title or a text is required. Emits `activity.created`.",
    security: authenticated,
    request: { body: jsonBody(activityInputSchema) },
    responses: { 200: json(activitySchema), ...errors },
  }),
  async (c) => c.json(await createActivity(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/activities/{id}",
    tags,
    summary: "Change a note or call",
    description:
      "Only notes and calls; by their author (with write access to the record) or by someone who manages the record.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(activityPatchSchema) },
    responses: { 200: json(activitySchema), ...errors },
  }),
  async (c) => c.json(await updateActivity(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/activities/{id}",
    tags,
    summary: "Delete a note or call",
    description:
      "Only notes and calls; by their author (with write access to the record) or by someone who manages the record.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => c.json(await deleteActivity(ctx(c), c.req.valid("param").id), 200),
);

export default router;
