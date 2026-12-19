import { createRoute } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  draft,
  edit,
  idResultSchema,
  listingSchema,
  detailsSchema,
  deleteDraftSchema,
  transitionSchema,
  bulkSchema,
  invitationResultSchema,
  inviteSchema,
  participantSchema,
  contactEventsSchema,
} from "@crm/shared/api/events";
import { requireRole, requireUser } from "../../core/context";
import { moduleEnabled } from "../../core/modules";
import { getPool } from "../../db/client";
import { ctx } from "../../http/context";
import { notFound } from "../../http/errors";
import { createRouter, json, jsonBody, errors, conflictResponse } from "../../http/openapi";
import { changeParticipant, createEvent, invite, transition } from "./events";
import { bulkInvite } from "./invitations";
import { deleteDraft, editEvent } from "./manage";
import { contactEvents, details, listEvents } from "./service";

const router = createRouter();
const common = { tags: ["Events"], security: [{ session: [] }] };
const params = idParamSchema;
const changed = { 200: json(okSchema), ...errors, ...conflictResponse };

// An Event organiser is a signed-in CRM member, never a service account.
// No existing API key scope grants access to event rosters.
router.use("/events/*", async (c, next) => {
  const context = ctx(c);
  requireUser(context);
  requireRole(context, "member");
  if (!(await moduleEnabled("events", context.db))) throw notFound();
  await next();
});

router.openapi(
  createRoute({
    ...common,
    method: "get",
    path: "/events",
    summary: "List events available to the organiser",
    responses: { 200: json(listingSchema), ...errors },
  }),
  async (c) => c.json(await listEvents(requireUser(ctx(c))), 200),
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events",
    summary: "Create an event draft",
    request: { body: jsonBody(draft) },
    responses: { 201: json(idResultSchema), ...errors },
  }),
  async (c) => c.json(await createEvent(getPool(), requireUser(ctx(c)), c.req.valid("json")), 201),
);
router.openapi(
  createRoute({
    ...common,
    method: "get",
    path: "/events/{id}",
    summary: "Show sessions, guest list and delivery status",
    request: { params },
    responses: { 200: json(detailsSchema), ...errors },
  }),
  async (c) => c.json(await details(requireUser(ctx(c)), c.req.valid("param").id), 200),
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events/{id}/edit",
    summary: "Update an event and its sessions",
    request: { params, body: jsonBody(edit) },
    responses: { 200: json(idResultSchema), ...errors, ...conflictResponse },
  }),
  async (c) =>
    c.json(
      await editEvent(getPool(), requireUser(ctx(c)), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events/{id}/delete",
    summary: "Delete an event draft",
    request: { params, body: jsonBody(deleteDraftSchema) },
    responses: changed,
  }),
  async (c) => {
    await deleteDraft(getPool(), requireUser(ctx(c)), c.req.valid("param").id, c.req.valid("json").revision);
    return c.json({ ok: true as const }, 200);
  },
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events/{id}/status",
    summary: "Publish, cancel or finish an event",
    request: { params, body: jsonBody(transitionSchema) },
    responses: changed,
  }),
  async (c) => {
    const { status, revision } = c.req.valid("json");
    await transition(getPool(), requireUser(ctx(c)), c.req.valid("param").id, status, revision);
    return c.json({ ok: true as const }, 200);
  },
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events/invite/{id}/bulk",
    summary: "Preview or send session invitations to addresses or a CRM segment",
    request: { params, body: jsonBody(bulkSchema) },
    responses: { 200: json(invitationResultSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await bulkInvite(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events/invite/{id}",
    summary: "Invite a guest to a session, including after cancellation",
    request: { params, body: jsonBody(inviteSchema) },
    responses: { 202: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    await invite(getPool(), requireUser(ctx(c)), c.req.valid("param").id, c.req.valid("json").email);
    return c.json({ ok: true as const }, 202);
  },
);
router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/events/participants/{id}",
    summary: "Cancel a place, check a guest in or undo a check-in",
    request: { params, body: jsonBody(participantSchema) },
    responses: changed,
  }),
  async (c) => {
    await changeParticipant(
      getPool(),
      c.req.valid("param").id,
      c.req.valid("json").action,
      requireUser(ctx(c)),
    );
    return c.json({ ok: true as const }, 200);
  },
);
router.openapi(
  createRoute({
    ...common,
    method: "get",
    path: "/events/by-contact/{id}",
    summary: "Show the contact's registrations for events the organiser manages",
    request: { params },
    responses: { 200: json(contactEventsSchema), ...errors },
  }),
  async (c) => c.json(await contactEvents(ctx(c), c.req.valid("param").id), 200),
);

export default router;
