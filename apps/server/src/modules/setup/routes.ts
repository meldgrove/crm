import { createRoute } from "@hono/zod-openapi";
import { authConfigSchema, setupSchema } from "@crm/shared/api/setup";
import { okSchema } from "@crm/shared/api/common";
import { createRouter, errors, json, jsonBody, conflictResponse } from "../../http/openapi";
import { getDb } from "../../db/client";
import { auth } from "../../auth/auth";
import { authConfig, createFirstAdmin } from "./service";
import { rateLimit } from "../../http/rate-limit";
import { trustedAuthHeaders } from "../../http/client-ip";

const router = createRouter();

router.openapi(
  createRoute({
    method: "get",
    path: "/auth-config",
    tags: ["Setup"],
    summary: "Sign-in options and whether first-run setup is needed",
    responses: { 200: json(authConfigSchema) },
  }),
  async (c) => c.json(await authConfig(getDb()), 200),
);

router.use("/setup", rateLimit("setup", 10, 600));
router.openapi(
  createRoute({
    method: "post",
    path: "/setup",
    tags: ["Setup"],
    summary: "Legacy password setup only. New installations require operator mapping.",
    request: { body: jsonBody(setupSchema) },
    responses: { 200: json(okSchema), ...conflictResponse, 422: errors[422] },
  }),
  async (c) => {
    const input = c.req.valid("json");
    await createFirstAdmin(getDb(), input);
    // Sign the new administrator in: copy the session cookie onto this response.
    const response = await auth().api.signInEmail({
      body: { email: input.email.toLowerCase(), password: input.password },
      headers: trustedAuthHeaders(c),
      asResponse: true,
    });
    for (const cookie of response.headers.getSetCookie()) c.header("set-cookie", cookie, { append: true });
    return c.json({ ok: true as const }, 200);
  },
);

export default router;
