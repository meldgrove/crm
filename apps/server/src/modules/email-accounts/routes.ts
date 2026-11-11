import { createRoute } from "@hono/zod-openapi";
import { z } from "zod";
import {
  emailAccountCreateSchema,
  emailAccountPatchSchema,
  emailAccountSchema,
  emailAccountTestResultSchema,
  inboundSecretSchema,
} from "@crm/shared/api/email-accounts";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
  rotateInboundSecret,
  testImapAccount,
  testSmtp,
  updateAccount,
} from "./service";

/** REST routes of the email-accounts module, mounted under /api/v1. Administrators only. */
const router = createRouter();
const tags = ["Email accounts"];

router.openapi(
  createRoute({
    method: "get",
    path: "/email-accounts",
    tags,
    summary: "List email accounts",
    security: authenticated,
    responses: { 200: json(z.object({ items: z.array(emailAccountSchema) })), ...errors },
  }),
  async (c) => c.json(await listAccounts(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-accounts",
    tags,
    summary: "Add an email account",
    description: "Passwords are stored encrypted and never returned; responses say whether one is set.",
    security: authenticated,
    request: { body: jsonBody(emailAccountCreateSchema) },
    responses: { 200: json(emailAccountSchema), ...errors },
  }),
  async (c) => c.json(await createAccount(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/email-accounts/{id}",
    tags,
    summary: "One email account",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(emailAccountSchema), ...errors },
  }),
  async (c) => c.json(await getAccount(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/email-accounts/{id}",
    tags,
    summary: "Change an email account",
    description:
      "A password field set to a string replaces the password, `null` removes it, leaving it out keeps it. `isDefault: true` makes the account the default of its team (or of the organization) and clears the previous default.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(emailAccountPatchSchema) },
    responses: { 200: json(emailAccountSchema), ...errors },
  }),
  async (c) => c.json(await updateAccount(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/email-accounts/{id}",
    tags,
    summary: "Delete an email account",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteAccount(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-accounts/{id}/test-smtp",
    tags,
    summary: "Send a test message to yourself",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(emailAccountTestResultSchema), ...errors },
  }),
  async (c) => c.json(await testSmtp(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-accounts/{id}/test-imap",
    tags,
    summary: "Connect to the IMAP server and open the mailbox",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(emailAccountTestResultSchema), ...errors },
  }),
  async (c) => c.json(await testImapAccount(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-accounts/{id}/inbound-secret",
    tags,
    summary: "Generate a new webhook secret",
    description:
      "The secret authenticates the inbound-email and email-events webhooks of this account (`Authorization: Bearer <secret>`). It is shown only in this response; the previous secret stops working.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(inboundSecretSchema), ...errors },
  }),
  async (c) => c.json(await rotateInboundSecret(ctx(c), c.req.valid("param").id), 200),
);

export default router;
