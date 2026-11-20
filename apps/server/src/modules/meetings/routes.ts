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
  meetingCreateSchema,
  meetingInviteResultSchema,
  meetingInviteSchema,
  meetingOrganizationsInputSchema,
  meetingParticipantsInputSchema,
  meetingPatchSchema,
  meetingSchema,
  relatedMeetingsQuerySchema,
  relatedMeetingsSchema,
} from "@crm/shared/api/meetings";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listRecords } from "../../records/listing";
import { exportRecords } from "../../records/export";
import {
  bulkMeetings,
  createMeeting,
  deleteMeeting,
  getMeeting,
  restoreMeeting,
  setOrganizations,
  setParticipants,
  updateMeeting,
} from "./service";
import { relatedMeetings } from "./related";
import { inviteParticipants, meetingIcs } from "./calendar";

/** REST routes of the meetings module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Meetings"];

router.openapi(
  createRoute({
    method: "get",
    path: "/meetings",
    tags,
    summary: "List meetings: search, filters, sort, columns and pages",
    description:
      "`filter` is a JSON FilterState, `columns` comma-separated field keys (see `GET /metadata/meeting/fields`). Filter by participant with the `participants` field, by organization with `organizations`, by deal with `dealId`.",
    security: authenticated,
    request: { query: recordListQuerySchema },
    responses: { 200: json(recordListSchema), ...errors },
  }),
  async (c) => c.json(await listRecords(ctx(c), "meeting", c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/meetings",
    tags,
    summary: "Create a meeting with participants, organizations and a deal",
    description:
      "`description` and `notes` are rich text (HTML, sanitized). `endAt` may not be before `startAt`. You need read access to every contact, organization and deal you link; API keys need `contacts:read` to link contacts.",
    security: authenticated,
    request: { body: jsonBody(meetingCreateSchema) },
    responses: { 200: json(meetingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createMeeting(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/meetings/related",
    tags,
    summary: "Upcoming and past meetings of a contact, organization or deal",
    description:
      "Pass exactly one of `contactId`, `organizationId` or `dealId` (read access to it; API keys need `contacts:read` for a contact). Lists only meetings you can read; upcoming meetings include ones in progress.",
    security: authenticated,
    request: { query: relatedMeetingsQuerySchema },
    responses: { 200: json(relatedMeetingsSchema), ...errors },
  }),
  async (c) => c.json(await relatedMeetings(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/meetings/bulk",
    tags,
    summary: "Set owner or team, or delete selected meetings",
    description: "Meetings have no tags: `add_tags` and `remove_tags` answer 422.",
    security: authenticated,
    request: { body: jsonBody(bulkActionSchema) },
    responses: { 200: json(bulkResultSchema), ...errors },
  }),
  async (c) => c.json(await bulkMeetings(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/meetings/export",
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
    const file = await exportRecords(ctx(c), "meeting", c.req.valid("json"));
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
    path: "/meetings/{id}",
    tags,
    summary: "A meeting",
    description: "`participants` lists only contacts you can read (API keys: with `contacts:read`).",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(meetingSchema), ...errors },
  }),
  async (c) => c.json(await getMeeting(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/meetings/{id}",
    tags,
    summary: "Change a meeting; send `version` to detect concurrent edits",
    description: "Complete or cancel a meeting by setting `status`.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(meetingPatchSchema) },
    responses: { 200: json(meetingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateMeeting(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/meetings/{id}",
    tags,
    summary: "Delete a meeting (it can be restored)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteMeeting(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/meetings/{id}/restore",
    tags,
    summary: "Restore a deleted meeting",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(meetingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await restoreMeeting(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/meetings/{id}/participants",
    tags,
    summary: "Set the participants (contacts) of a meeting",
    description:
      "The participants you can see become exactly `contactIds` (read access to each); participants you cannot see stay. API keys need `contacts:read`.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(meetingParticipantsInputSchema) },
    responses: { 200: json(meetingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await setParticipants(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/meetings/{id}/organizations",
    tags,
    summary: "Set the organizations of a meeting",
    description:
      "The organizations you can see become exactly `organizationIds` (read access to each); organizations you cannot see stay.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(meetingOrganizationsInputSchema) },
    responses: { 200: json(meetingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await setOrganizations(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/meetings/{id}/ics",
    tags,
    summary: "The meeting as an iCalendar file",
    security: authenticated,
    request: { params: idParamSchema },
    responses: {
      200: { description: "iCalendar file", content: { "text/calendar": { schema: z.string() } } },
      ...errors,
    },
  }),
  async (c) => {
    const file = await meetingIcs(ctx(c), c.req.valid("param").id);
    return c.body(file.ics, 200, {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
    });
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/meetings/{id}/invite",
    tags,
    summary: "Email a calendar invitation to the participants",
    description:
      "One email with an .ics invitation per participant with an email address (or per chosen participant). Sent invitations appear on the contacts' timelines.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(meetingInviteSchema) },
    responses: { 200: json(meetingInviteResultSchema), ...errors },
  }),
  async (c) => c.json(await inviteParticipants(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

export default router;
