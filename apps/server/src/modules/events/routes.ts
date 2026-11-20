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
  contactRegistrationsQuerySchema,
  contactRegistrationsSchema,
  emailScheduleCreateSchema,
  emailSchedulePatchSchema,
  emailScheduleSchema,
  eventCloneSchema,
  eventCreateSchema,
  eventPatchSchema,
  eventReportSchema,
  eventSchema,
  eventTransitionSchema,
  invitationSchema,
  inviteSchema,
  orderSchema,
  registrationCreateSchema,
  registrationExportSchema,
  registrationFieldInputSchema,
  registrationFieldPatchSchema,
  registrationFieldSchema,
  registrationListQuerySchema,
  registrationListSchema,
  registrationPatchSchema,
  registrationSchema,
  sessionInputSchema,
  sessionPatchSchema,
  sessionSchema,
  type EventStatus,
} from "@crm/shared/api/events";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listRecords } from "../../records/listing";
import { exportRecords } from "../../records/export";
import {
  bulkEvents,
  cloneEvent,
  createEvent,
  deleteEvent,
  getEvent,
  restoreEvent,
  setEventStatus,
  updateEvent,
} from "./service";
import {
  createQuestion,
  createSession,
  deleteQuestion,
  deleteSession,
  listQuestions,
  listSessions,
  orderQuestions,
  orderSessions,
  updateQuestion,
  updateSession,
} from "./sessions";
import {
  checkIn,
  contactRegistrations,
  createRegistration,
  deleteRegistration,
  exportRegistrations,
  getRegistration,
  listRegistrations,
  undoCheckIn,
  updateRegistration,
} from "./registrations";
import { inviteSegment, listInvitations } from "./invitations";
import { cancelSchedule, createSchedule, deleteSchedule, listSchedules, updateSchedule } from "./schedules";
import { eventReport } from "./report";
// Registers the `event.*` and `registration.*` merge fields at startup.
import "./merge-fields";

/** REST routes of the events module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Events"];
const registrationTags = ["Event registrations"];
const emailTags = ["Event emails"];

const csvResponse = { description: "CSV file", content: { "text/csv": { schema: z.string() } } } as const;
const sessionParams = idParamSchema.extend({ sessionId: z.uuid() });
const questionParams = idParamSchema.extend({ fieldId: z.uuid() });
const ok = { ok: true as const };

// ── Events ───────────────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/events",
    tags,
    summary: "List events: search, filters, sort, columns and pages",
    description:
      "`filter` is a JSON FilterState, `columns` comma-separated field keys (see `GET /metadata/event/fields`).",
    security: authenticated,
    request: { query: recordListQuerySchema },
    responses: { 200: json(recordListSchema), ...errors },
  }),
  async (c) => c.json(await listRecords(ctx(c), "event", c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events",
    tags,
    summary: "Create an event (a draft)",
    description: "Without `slug`, the address of the public page is derived from the title.",
    security: authenticated,
    request: { body: jsonBody(eventCreateSchema) },
    responses: { 200: json(eventSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createEvent(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/bulk",
    tags,
    summary: "Add or remove tags, set owner or team, or delete selected events",
    security: authenticated,
    request: { body: jsonBody(bulkActionSchema) },
    responses: { 200: json(bulkResultSchema), ...errors },
  }),
  async (c) => c.json(await bulkEvents(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/export",
    tags,
    summary: "Export the list as CSV (at most 10,000 rows)",
    security: authenticated,
    request: { body: jsonBody(exportRequestSchema) },
    responses: { 200: csvResponse, ...errors },
  }),
  async (c) => {
    const file = await exportRecords(ctx(c), "event", c.req.valid("json"));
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
    path: "/events/{id}",
    tags,
    summary: "An event with its sessions, questions and registration counts",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(eventSchema), ...errors },
  }),
  async (c) => c.json(await getEvent(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/events/{id}",
    tags,
    summary: "Change an event; send `version` to detect concurrent edits",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(eventPatchSchema) },
    responses: { 200: json(eventSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateEvent(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/events/{id}",
    tags,
    summary: "Delete an event (it can be restored); pending emails and invitations stop",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteEvent(ctx(c), c.req.valid("param").id);
    return c.json(ok, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/restore",
    tags,
    summary: "Restore a deleted event",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(eventSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await restoreEvent(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/clone",
    tags,
    summary: "Copy an event as a new draft (sessions and questions included)",
    description:
      "The copy is checked as a new event: an archived team, an inactive owner (copies by API keys keep the owner) or custom values that miss the fields' current rules answer 422. Values of archived fields and options are kept.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(eventCloneSchema) },
    responses: { 200: json(eventSchema), ...errors },
  }),
  async (c) => c.json(await cloneEvent(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

const TRANSITIONS: { path: string; status: EventStatus; summary: string }[] = [
  { path: "publish", status: "published", summary: "Publish the event (needs a start and a valid address)" },
  { path: "unpublish", status: "draft", summary: "Back to draft: the public page disappears" },
  {
    path: "cancel",
    status: "cancelled",
    summary: "Cancel the event; pending invitations and reminders stop",
  },
  { path: "complete", status: "completed", summary: "Mark the event as completed" },
];

for (const transition of TRANSITIONS) {
  router.openapi(
    createRoute({
      method: "post",
      path: `/events/{id}/${transition.path}`,
      tags,
      summary: transition.summary,
      security: authenticated,
      request: { params: idParamSchema, body: jsonBody(eventTransitionSchema) },
      responses: { 200: json(eventSchema), ...errors, ...conflictResponse },
    }),
    async (c) =>
      c.json(
        await setEventStatus(ctx(c), c.req.valid("param").id, transition.status, c.req.valid("json").version),
        200,
      ),
  );
}

router.openapi(
  createRoute({
    method: "get",
    path: "/events/{id}/report",
    tags,
    summary: "Registration counts, RSVPs, attendance and registrations per day",
    description:
      "Counts include only contacts you can read (API keys: with `contacts:read`); places taken counts every registration.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(eventReportSchema), ...errors },
  }),
  async (c) => c.json(await eventReport(ctx(c), c.req.valid("param").id), 200),
);

// ── Sessions ─────────────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/events/{id}/sessions",
    tags,
    summary: "Sessions (programme) of an event, in order",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(z.object({ items: z.array(sessionSchema) })), ...errors },
  }),
  async (c) => c.json({ items: await listSessions(ctx(c), c.req.valid("param").id) }, 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/sessions",
    tags,
    summary: "Add a session",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(sessionInputSchema) },
    responses: { 200: json(sessionSchema), ...errors },
  }),
  async (c) => c.json(await createSession(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/sessions/order",
    tags,
    summary: "Reorder sessions (every session id, in the new order)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(orderSchema) },
    responses: { 200: json(z.object({ items: z.array(sessionSchema) })), ...errors },
  }),
  async (c) =>
    c.json({ items: await orderSessions(ctx(c), c.req.valid("param").id, c.req.valid("json").ids) }, 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/events/{id}/sessions/{sessionId}",
    tags,
    summary: "Change a session",
    security: authenticated,
    request: { params: sessionParams, body: jsonBody(sessionPatchSchema) },
    responses: { 200: json(sessionSchema), ...errors },
  }),
  async (c) => {
    const { id, sessionId } = c.req.valid("param");
    return c.json(await updateSession(ctx(c), id, sessionId, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/events/{id}/sessions/{sessionId}",
    tags,
    summary: "Remove a session",
    security: authenticated,
    request: { params: sessionParams },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    const { id, sessionId } = c.req.valid("param");
    await deleteSession(ctx(c), id, sessionId);
    return c.json(ok, 200);
  },
);

// ── Registration questions ───────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/events/{id}/registration-fields",
    tags,
    summary: "Questions of the registration form, in order",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(z.object({ items: z.array(registrationFieldSchema) })), ...errors },
  }),
  async (c) => c.json({ items: await listQuestions(ctx(c), c.req.valid("param").id) }, 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/registration-fields",
    tags,
    summary: "Add a question to the registration form",
    description: "The key (default: from the label) is permanent: answers are stored under it.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(registrationFieldInputSchema) },
    responses: { 200: json(registrationFieldSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createQuestion(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/registration-fields/order",
    tags,
    summary: "Reorder the questions (every question id, in the new order)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(orderSchema) },
    responses: { 200: json(z.object({ items: z.array(registrationFieldSchema) })), ...errors },
  }),
  async (c) =>
    c.json({ items: await orderQuestions(ctx(c), c.req.valid("param").id, c.req.valid("json").ids) }, 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/events/{id}/registration-fields/{fieldId}",
    tags,
    summary: "Change a question (its key stays)",
    security: authenticated,
    request: { params: questionParams, body: jsonBody(registrationFieldPatchSchema) },
    responses: { 200: json(registrationFieldSchema), ...errors },
  }),
  async (c) => {
    const { id, fieldId } = c.req.valid("param");
    return c.json(await updateQuestion(ctx(c), id, fieldId, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/events/{id}/registration-fields/{fieldId}",
    tags,
    summary: "Remove a question; answers already given stay on the registrations",
    security: authenticated,
    request: { params: questionParams },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    const { id, fieldId } = c.req.valid("param");
    await deleteQuestion(ctx(c), id, fieldId);
    return c.json(ok, 200);
  },
);

// ── Registrations ────────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/events/{id}/registrations",
    tags: registrationTags,
    summary: "Registrations of an event: search by name or email, status filter, pages",
    description:
      "Only registrations of contacts you can read (API keys: with `contacts:read`). `counts` covers them all, before search and filters.",
    security: authenticated,
    request: { params: idParamSchema, query: registrationListQuerySchema },
    responses: { 200: json(registrationListSchema), ...errors },
  }),
  async (c) => c.json(await listRegistrations(ctx(c), c.req.valid("param").id, c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/registrations",
    tags: registrationTags,
    summary: "Register a contact",
    description:
      "Needs read access to the contact (API keys: `contacts:read` too). Default status `registered`. A full event puts the registration on the waitlist when it has one and answers 409 otherwise.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(registrationCreateSchema) },
    responses: { 200: json(registrationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await createRegistration(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/registrations/export",
    tags: registrationTags,
    summary: "Export registrations as CSV, one column per question",
    description:
      "The registrations of the list's search and filters, at most 10,000; a larger set answers 422. Only registrations of contacts you can read (API keys: with `contacts:read`). Viewers can't export.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(registrationExportSchema) },
    responses: { 200: csvResponse, ...errors },
  }),
  async (c) => {
    const file = await exportRegistrations(ctx(c), c.req.valid("param").id, c.req.valid("json"));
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
    path: "/registrations",
    tags: registrationTags,
    summary: "A contact's event registrations (events you can read)",
    description: "Needs read access to the contact. API keys need `contacts:read` too.",
    security: authenticated,
    request: { query: contactRegistrationsQuerySchema },
    responses: { 200: json(contactRegistrationsSchema), ...errors },
  }),
  async (c) => c.json(await contactRegistrations(ctx(c), c.req.valid("query").contactId), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/registrations/{id}",
    tags: registrationTags,
    summary: "A registration",
    description:
      "404 unless you can read its event and its contact (API keys: with `contacts:read`), here and on every `/registrations/{id}` endpoint.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(registrationSchema), ...errors },
  }),
  async (c) => c.json(await getRegistration(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/registrations/{id}",
    tags: registrationTags,
    summary: "Change a registration's status, RSVP or answers",
    description:
      "Entering `registered` needs a free place (409 otherwise). An `rsvp` without `status` answers an open invitation: `accepted` takes a place (or the waitlist), `declined` cancels it. A freed place moves the waitlist up.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(registrationPatchSchema) },
    responses: { 200: json(registrationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateRegistration(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/registrations/{id}",
    tags: registrationTags,
    summary: "Delete a registration; a freed place moves the waitlist up",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteRegistration(ctx(c), c.req.valid("param").id);
    return c.json(ok, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/registrations/{id}/check-in",
    tags: registrationTags,
    summary: "Check in (any registration but a cancelled one)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(registrationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await checkIn(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/registrations/{id}/undo-check-in",
    tags: registrationTags,
    summary: "Remove a check-in (the registration becomes registered)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(registrationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await undoCheckIn(ctx(c), c.req.valid("param").id), 200),
);

// ── Invitations ──────────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/invite",
    tags: registrationTags,
    summary: "Invite a segment (runs in the background)",
    description:
      "Registers the segment's contacts you can read (with an email address) as open invitations: `pending` with `invitedAt` and no RSVP. Existing registrations stay. With `email`, the invitation is sent once everyone is registered; the email needs the permission to send mailings: the manager role (API keys: also `mailings:write` and `contacts:read`). Needs the `segments:read` scope too.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(inviteSchema) },
    responses: { 200: json(invitationSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await inviteSegment(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/events/{id}/invitations",
    tags: registrationTags,
    summary: "Invitation runs of the event with their progress",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(z.object({ items: z.array(invitationSchema) })), ...errors },
  }),
  async (c) => c.json(await listInvitations(ctx(c), c.req.valid("param").id), 200),
);

// ── Email schedules ──────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/events/{id}/emails",
    tags: emailTags,
    summary: "Scheduled invitations, reminders and follow-ups",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(z.object({ items: z.array(emailScheduleSchema) })), ...errors },
  }),
  async (c) => c.json(await listSchedules(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/events/{id}/emails",
    tags: emailTags,
    summary: "Schedule an email to registrations (by status) or a segment",
    description:
      "At `scheduledAt` it becomes a mailing to the audience's contacts that you can read. Registrations need write access to the event; a segment also needs the permission to send mailings: the manager role (API keys: also `mailings:write` and `contacts:read`), when it is saved and when it runs. Merge fields: `event.*`, `registration.*` and the usual ones.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(emailScheduleCreateSchema) },
    responses: { 200: json(emailScheduleSchema), ...errors },
  }),
  async (c) => c.json(await createSchedule(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/event-emails/{id}",
    tags: emailTags,
    summary: "Change a pending or failed email (a failed one is scheduled again)",
    description:
      "The email then runs with your access. An email to a segment needs the permission to send mailings: the manager role (API keys: also `mailings:write` and `contacts:read`).",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(emailSchedulePatchSchema) },
    responses: { 200: json(emailScheduleSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateSchedule(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/event-emails/{id}/cancel",
    tags: emailTags,
    summary: "Cancel a pending email (409 once it was prepared as a mailing)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(emailScheduleSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await cancelSchedule(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/event-emails/{id}",
    tags: emailTags,
    summary: "Delete a scheduled email (a prepared mailing stays)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    await deleteSchedule(ctx(c), c.req.valid("param").id);
    return c.json(ok, 200);
  },
);

export default router;
