import { createRoute } from "@hono/zod-openapi";
import { emailAccountTestResultSchema } from "@crm/shared/api/email-accounts";
import { systemEmailInputSchema, systemEmailSchema } from "@crm/shared/api/system-email";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { getSystemEmail, testSystemEmail, updateSystemEmail } from "./service";

/** REST routes of the system email, mounted under /api/v1. Administrators only. */
const router = createRouter();
const tags = ["Email accounts"];

router.openapi(
  createRoute({
    method: "get",
    path: "/system-email",
    tags,
    summary: "The mail server for messages no email account applies to",
    description: "The SMTP URL is stored encrypted and never returned; the response names only its server.",
    security: authenticated,
    responses: { 200: json(systemEmailSchema), ...errors },
  }),
  async (c) => c.json(await getSystemEmail(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/system-email",
    tags,
    summary: "Change the system email",
    description:
      "Partial: `smtpUrl` set to a string replaces the server, `null` removes it, leaving it out keeps it; the same for `from`.",
    security: authenticated,
    request: { body: jsonBody(systemEmailInputSchema) },
    responses: { 200: json(systemEmailSchema), ...errors },
  }),
  async (c) => c.json(await updateSystemEmail(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/system-email/test",
    tags,
    summary: "Send a test message through the system email to yourself",
    security: authenticated,
    responses: { 200: json(emailAccountTestResultSchema), ...errors },
  }),
  async (c) => c.json(await testSystemEmail(ctx(c)), 200),
);

export default router;
