import { createRoute } from "@hono/zod-openapi";
import { meSchema, sessionListSchema, updateMeSchema } from "@crm/shared/api/me";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import { revokeSessionsResultSchema } from "@crm/shared/api/users";
import { createRouter, errors, json, jsonBody, authenticated } from "../../http/openapi";
import { ctx } from "../../http/context";
import { auth } from "../../auth/auth";
import { getMe, listMySessions, revokeMySession, signOutEverywhere, updateMe } from "./service";

const router = createRouter();

router.openapi(
  createRoute({
    method: "get",
    path: "/me",
    tags: ["Account"],
    summary: "The signed-in person",
    security: authenticated,
    responses: { 200: json(meSchema), ...errors },
  }),
  async (c) => c.json(await getMe(ctx(c, { allowPendingEnrollment: true })), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/me",
    tags: ["Account"],
    summary: "Change your name or preferences",
    security: authenticated,
    request: { body: jsonBody(updateMeSchema) },
    responses: { 200: json(meSchema), ...errors },
  }),
  async (c) => c.json(await updateMe(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/me/sessions",
    tags: ["Account"],
    summary: "Your sessions (browsers and devices you're signed in on)",
    security: authenticated,
    responses: { 200: json(sessionListSchema), ...errors },
  }),
  async (c) => c.json({ items: await listMySessions(ctx(c)) }, 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/me/sessions/{id}",
    tags: ["Account"],
    summary: "Sign out one of your sessions",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await revokeMySession(ctx(c, { allowPendingEnrollment: true }), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/me/sign-out-everywhere",
    tags: ["Account"],
    summary: "Sign out everywhere, including this browser",
    security: authenticated,
    responses: { 200: json(revokeSessionsResultSchema), ...errors },
  }),
  async (c) => {
    const result = await signOutEverywhere(ctx(c, { allowPendingEnrollment: true }));
    // Clear this browser's session cookies too.
    const cookies = (await auth().$context).authCookies;
    for (const cookie of [cookies.sessionToken, cookies.sessionData, cookies.dontRememberToken]) {
      const secure = cookie.attributes.secure ? "; Secure" : "";
      c.header("set-cookie", `${cookie.name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`, {
        append: true,
      });
    }
    return c.json(result, 200);
  },
);

export default router;
