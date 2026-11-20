import { createRoute } from "@hono/zod-openapi";
import { z } from "zod";
import {
  addressHashParamSchema,
  emailDetailQuerySchema,
  emailDetailSchema,
  emailListQuerySchema,
  emailSummarySchema,
  recipientSearchQuerySchema,
  recipientSuggestionsSchema,
  sendEmailResultSchema,
  sendEmailSchema,
  suppressionInputSchema,
  suppressionListQuerySchema,
  suppressionSchema,
} from "@crm/shared/api/email";
import { senderAccountSchema } from "@crm/shared/api/email-accounts";
import { idParamSchema, listResponseSchema, okSchema } from "@crm/shared/api/common";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { getEmail, listEmails, recipientSuggestions, sendEmail } from "./service";
import { addSuppression, listSuppressions, removeSuppression } from "./suppressions";
import { senderAccounts } from "../email-accounts/service";
import webhooks from "./webhooks";

/** REST routes of the emails module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Emails"];

router.openapi(
  createRoute({
    method: "post",
    path: "/emails/send",
    tags,
    summary: "Send an email to contacts or addresses",
    description:
      "Queues one message (member or higher, read access to every contact). Merge fields are filled in when there is a single recipient; the organization's signature is appended. Once sent it appears in the email log and on the contacts' timelines. An address is linked to a contact you can read; API keys without `contacts:read` link none. Suppressed addresses still receive one-to-one mail; `recipients[].suppressed` names them.",
    security: authenticated,
    request: { body: jsonBody(sendEmailSchema) },
    responses: { 200: json(sendEmailResultSchema), ...errors },
  }),
  async (c) => c.json(await sendEmail(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/emails/accounts",
    tags,
    summary: "Email accounts you can send from",
    security: authenticated,
    responses: { 200: json(z.object({ items: z.array(senderAccountSchema) })), ...errors },
  }),
  async (c) => c.json(await senderAccounts(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/emails/recipients",
    tags,
    summary: "Find contacts to write to",
    description:
      "Contacts with an email address you can read, by search text (`q`) or ids, with their suppression.",
    security: authenticated,
    request: { query: recipientSearchQuerySchema },
    responses: { 200: json(recipientSuggestionsSchema), ...errors },
  }),
  async (c) => c.json(await recipientSuggestions(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/emails",
    tags,
    summary: "The email log",
    description: "Messages linked to contacts you can read, and your own messages; newest first.",
    security: authenticated,
    request: { query: emailListQuerySchema },
    responses: { 200: json(listResponseSchema(emailSummarySchema)), ...errors },
  }),
  async (c) => c.json(await listEmails(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/emails/{id}",
    tags,
    summary: "One email with its thread",
    description: "Remote images are removed from the HTML unless `remoteImages=true`.",
    security: authenticated,
    request: { params: idParamSchema, query: emailDetailQuerySchema },
    responses: { 200: json(emailDetailSchema), ...errors },
  }),
  async (c) =>
    c.json(
      await getEmail(ctx(c), c.req.valid("param").id, { remoteImages: c.req.valid("query").remoteImages }),
      200,
    ),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/suppressions",
    tags: ["Suppressions"],
    summary: "Suppressed addresses (administrators)",
    security: authenticated,
    request: { query: suppressionListQuerySchema },
    responses: { 200: json(listResponseSchema(suppressionSchema)), ...errors },
  }),
  async (c) => c.json(await listSuppressions(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/suppressions",
    tags: ["Suppressions"],
    summary: "Suppress an address (administrators)",
    description: "Mailings skip the address; contacts with it are marked. Default reason: `manual`.",
    security: authenticated,
    request: { body: jsonBody(suppressionInputSchema) },
    responses: { 200: json(suppressionSchema), ...errors },
  }),
  async (c) => c.json(await addSuppression(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/suppressions/{addressHash}",
    tags: ["Suppressions"],
    summary: "Allow mailings to an address again (administrators)",
    security: authenticated,
    request: { params: addressHashParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await removeSuppression(ctx(c), c.req.valid("param").addressHash);
    return c.json({ ok: true as const }, 200);
  },
);

router.route("/", webhooks);

export default router;
