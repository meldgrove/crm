import { createRoute } from "@hono/zod-openapi";
import {
  mailingAudiencePreviewInputSchema,
  mailingAudiencePreviewSchema,
  mailingCreateSchema,
  mailingListQuerySchema,
  mailingPatchSchema,
  mailingPreviewInputSchema,
  mailingPreviewSchema,
  mailingRecipientSchema,
  mailingRecipientsQuerySchema,
  mailingRetryResultSchema,
  mailingSchema,
  mailingSendInputSchema,
  mailingSummarySchema,
  mailingTestInputSchema,
  mailingTestResultSchema,
} from "@crm/shared/api/mailings";
import { idParamSchema, listResponseSchema, okSchema } from "@crm/shared/api/common";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  audiencePreview,
  backToDraft,
  cancelMailing,
  createMailing,
  deleteMailing,
  getMailing,
  listMailings,
  listRecipients,
  previewMailing,
  retryFailed,
  sendMailing,
  sendTest,
  updateMailing,
} from "./service";

/** REST routes of the mailings module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Mailings"];

router.openapi(
  createRoute({
    method: "get",
    path: "/mailings",
    tags,
    summary: "List the mailings you can read",
    description: "Newest first, with recipient counts by status.",
    security: authenticated,
    request: { query: mailingListQuerySchema },
    responses: { 200: json(listResponseSchema(mailingSummarySchema)), ...errors },
  }),
  async (c) => c.json(await listMailings(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/preview",
    tags,
    summary: "Render a mailing message",
    description:
      "Fills in merge fields for a contact you can read, or example values, and adds the unsubscribe footer a mailing gets when its body has no `{{unsubscribe.url}}`.",
    security: authenticated,
    request: { body: jsonBody(mailingPreviewInputSchema) },
    responses: { 200: json(mailingPreviewSchema), ...errors },
  }),
  async (c) => c.json(await previewMailing(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings",
    tags,
    summary: "Create a draft mailing",
    description: "Members and higher. The body is sanitized; merge fields are checked when it is sent.",
    security: authenticated,
    request: { body: jsonBody(mailingCreateSchema) },
    responses: { 200: json(mailingSchema), ...errors },
  }),
  async (c) => c.json(await createMailing(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/mailings/{id}",
    tags,
    summary: "One mailing",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(mailingSchema), ...errors },
  }),
  async (c) => c.json(await getMailing(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/mailings/{id}",
    tags,
    summary: "Change a mailing",
    description:
      "Write access. Content (subject, body, template, account, audience, tracking) changes only while it is a draft (409 otherwise); changing the team needs manage access.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(mailingPatchSchema) },
    responses: { 200: json(mailingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateMailing(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/mailings/{id}",
    tags,
    summary: "Delete a mailing (manage access)",
    description: "Not while it is scheduled or sending (409): cancel it first.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    await deleteMailing(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/{id}/audience-preview",
    tags,
    summary: "Count the recipients of the mailing's audience",
    description:
      "Recipients, suppressed addresses, contacts without an address or that you can't read, and the first recipients. Pass `audience` to count another audience than the saved one.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(mailingAudiencePreviewInputSchema) },
    responses: { 200: json(mailingAudiencePreviewSchema), ...errors },
  }),
  async (c) => c.json(await audiencePreview(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/{id}/test",
    tags,
    summary: "Send a test copy to yourself",
    description:
      "Signed-in people only (not API keys). The subject starts with `[Test]`; there is no tracking and the unsubscribe link does nothing.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(mailingTestInputSchema) },
    responses: { 200: json(mailingTestResultSchema), ...errors },
  }),
  async (c) => c.json(await sendTest(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/{id}/send",
    tags,
    summary: "Send a draft now or schedule it",
    description:
      "Managers and higher, with write access. Refuses unknown merge fields and audiences without recipients. A scheduled mailing starts when due, with the access of the person who scheduled it.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(mailingSendInputSchema) },
    responses: { 200: json(mailingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await sendMailing(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/{id}/cancel",
    tags,
    summary: "Cancel a scheduled or sending mailing",
    description:
      "Managers. A scheduled mailing goes back to draft. A sending mailing stops: recipients not sent yet become `cancelled`.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(mailingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await cancelMailing(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/{id}/back-to-draft",
    tags,
    summary: "Make a mailing that never started a draft again",
    description:
      "Managers. For a mailing that failed before it started, for example because the person who scheduled it lost access. 409 for any other mailing.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(mailingSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await backToDraft(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/mailings/{id}/retry-failed",
    tags,
    summary: "Send to the failed recipients again",
    description: "Managers. Recipients with the status `unknown` are never sent again automatically.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(mailingRetryResultSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await retryFailed(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/mailings/{id}/recipients",
    tags,
    summary: "Recipients of a mailing",
    description: "Recipients whose contact you can read, with their delivery status.",
    security: authenticated,
    request: { params: idParamSchema, query: mailingRecipientsQuerySchema },
    responses: { 200: json(listResponseSchema(mailingRecipientSchema)), ...errors },
  }),
  async (c) => c.json(await listRecipients(ctx(c), c.req.valid("param").id, c.req.valid("query")), 200),
);

export default router;
