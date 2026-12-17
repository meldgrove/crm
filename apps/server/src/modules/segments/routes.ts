import { createRoute } from "@hono/zod-openapi";
import {
  contactSegmentsSchema,
  segmentCreateSchema,
  segmentDetailSchema,
  segmentListQuerySchema,
  segmentMemberSchema,
  segmentMembersChangeSchema,
  segmentMembersQuerySchema,
  segmentMembersResultSchema,
  segmentPatchSchema,
  segmentPreviewInputSchema,
  segmentPreviewSchema,
  segmentSchema,
  segmentSnapshotInputSchema,
  segmentUsageSchema,
} from "@crm/shared/api/segments";
import { idParamSchema, listResponseSchema, okSchema } from "@crm/shared/api/common";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  addSegmentMembers,
  contactSegments,
  createSegment,
  deleteSegment,
  getSegment,
  listMembers,
  listSegments,
  previewSegment,
  removeSegmentMembers,
  segmentUsage,
  snapshotSegment,
  updateSegment,
} from "./service";

/** REST routes of the segments module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Segments"];

router.openapi(
  createRoute({
    method: "get",
    path: "/contacts/{id}/segments",
    tags,
    summary: "Segments that include a contact",
    description:
      "Requires contacts:read and segments:read. Lists readable static and dynamic segments by name. If a filter can't be evaluated, its segment is omitted and incomplete is true.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(contactSegmentsSchema), ...errors },
  }),
  async (c) => c.json(await contactSegments(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/segments",
    tags,
    summary: "List the segments you can read",
    description: "Sorted by name. `memberCount` is the number of contacts in the segment that you can read.",
    security: authenticated,
    request: { query: segmentListQuerySchema },
    responses: { 200: json(listResponseSchema(segmentSchema)), ...errors },
  }),
  async (c) => c.json(await listSegments(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/segments/preview",
    tags,
    summary: "Count and sample of a contact filter",
    description: "The contacts you can read that match a filter, for building a dynamic segment.",
    security: authenticated,
    request: { body: jsonBody(segmentPreviewInputSchema) },
    responses: { 200: json(segmentPreviewSchema), ...errors },
  }),
  async (c) => c.json(await previewSegment(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/segments",
    tags,
    summary: "Create a segment",
    description:
      "Static segments hold explicit members (`contactIds` adds the first ones); dynamic segments need `filters` (a FilterState over contacts).",
    security: authenticated,
    request: { body: jsonBody(segmentCreateSchema) },
    responses: { 200: json(segmentDetailSchema), ...errors },
  }),
  async (c) => c.json(await createSegment(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/segments/{id}",
    tags,
    summary: "One segment",
    description: "`filterProblem` explains why a dynamic segment's stored filter can't be evaluated.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(segmentDetailSchema), ...errors },
  }),
  async (c) => c.json(await getSegment(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/segments/{id}",
    tags,
    summary: "Change a segment",
    description: "Write access; changing the team needs manage access. Only dynamic segments take `filters`.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(segmentPatchSchema) },
    responses: { 200: json(segmentDetailSchema), ...errors },
  }),
  async (c) => c.json(await updateSegment(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/segments/{id}",
    tags,
    summary: "Delete a segment (manage access)",
    description: "Refused (409) while a scheduled mailing uses it.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    await deleteSegment(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "get",
    path: "/segments/{id}/members",
    tags,
    summary: "Contacts in a segment",
    description:
      "Only contacts you can read. Dynamic segments are evaluated now; an unusable filter answers 422.",
    security: authenticated,
    request: { params: idParamSchema, query: segmentMembersQuerySchema },
    responses: { 200: json(listResponseSchema(segmentMemberSchema)), ...errors },
  }),
  async (c) => c.json(await listMembers(ctx(c), c.req.valid("param").id, c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/segments/{id}/members",
    tags,
    summary: "Add contacts to a static segment",
    description: "Write access to the segment; contacts you can't read are skipped.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(segmentMembersChangeSchema) },
    responses: { 200: json(segmentMembersResultSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await addSegmentMembers(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/segments/{id}/members",
    tags,
    summary: "Remove contacts from a static segment",
    description: "Write access to the segment; contacts you can't read are skipped.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(segmentMembersChangeSchema) },
    responses: { 200: json(segmentMembersResultSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await removeSegmentMembers(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/segments/{id}/snapshot",
    tags,
    summary: "Copy a segment's current members into a new static segment",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(segmentSnapshotInputSchema) },
    responses: { 200: json(segmentDetailSchema), ...errors },
  }),
  async (c) => c.json(await snapshotSegment(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/segments/{id}/usage",
    tags,
    summary: "Mailings that use a segment",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(segmentUsageSchema), ...errors },
  }),
  async (c) => c.json(await segmentUsage(ctx(c), c.req.valid("param").id), 200),
);

export default router;
