import { createRoute } from "@hono/zod-openapi";
import { idParamSchema } from "@crm/shared/api/common";
import {
  acceptInvitationResultSchema,
  acceptInvitationSchema,
  invitationInfoSchema,
  invitationResultSchema,
  invitationTokenParamSchema,
  inviteUserSchema,
  onboardingSchema,
  revokeSessionsResultSchema,
  updateUserSchema,
  userListQuerySchema,
  userListSchema,
  userSchema,
} from "@crm/shared/api/users";
import { createRouter, errors, json, jsonBody, authenticated, conflictResponse } from "../../http/openapi";
import { ctx } from "../../http/context";
import { rateLimit } from "../../http/rate-limit";
import { clientIp, trustedAuthHeaders } from "../../http/client-ip";
import { getDb } from "../../db/client";
import { auth } from "../../auth/auth";
import {
  getUser,
  inviteUser,
  onboarding,
  listUsers,
  resendInvitation,
  resetTwoFactor,
  revokeUserSessions,
  updateUser,
} from "./service";
import { acceptInvitation, getInvitationInfo } from "./invitations";

/** REST routes of the users module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Users"];

router.openapi(
  createRoute({
    method: "get",
    path: "/onboarding",
    tags,
    summary: "Check organization setup and the external sign-in provider (administrators)",
    security: authenticated,
    responses: { 200: json(onboardingSchema), ...errors },
  }),
  async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await onboarding(ctx(c)), 200);
  },
);

router.openapi(
  createRoute({
    method: "get",
    path: "/users",
    tags,
    summary: "List people (administrators)",
    security: authenticated,
    request: { query: userListQuerySchema },
    responses: { 200: json(userListSchema), ...errors },
  }),
  async (c) => c.json(await listUsers(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/users",
    tags,
    summary: "Invite a person (administrators)",
    description:
      "Creates the account. Optionally link a new staff account by verified external subject and current policy revision. Legacy password invitations are valid for 7 days.",
    security: authenticated,
    request: { body: jsonBody(inviteUserSchema) },
    responses: { 200: json(invitationResultSchema), ...conflictResponse, ...errors },
  }),
  async (c) => c.json(await inviteUser(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/users/{id}",
    tags,
    summary: "One person (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(userSchema), ...errors },
  }),
  async (c) => c.json(await getUser(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/users/{id}",
    tags,
    summary: "Change a person's name, role, activation or teams (administrators)",
    description:
      "Deactivation ends the person's sessions and revokes open invitations and personal Hub connections. Administrators cannot deactivate themselves. Directory groups determine access in group mode.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(updateUserSchema) },
    responses: { 200: json(userSchema), ...conflictResponse, ...errors },
  }),
  async (c) => c.json(await updateUser(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/users/{id}/invitation",
    tags,
    summary: "Send a new invitation link (administrators)",
    description: "Revokes earlier links. Only for active people without a password.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(invitationResultSchema), ...conflictResponse, ...errors },
  }),
  async (c) => c.json(await resendInvitation(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/users/{id}/revoke-sessions",
    tags,
    summary: "Sign a person out everywhere (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(revokeSessionsResultSchema), ...errors },
  }),
  async (c) => c.json(await revokeUserSessions(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/users/{id}/reset-two-factor",
    tags,
    summary: "Turn off a person's two-factor authentication (administrators)",
    description: "For people who lost their authenticator and backup codes. Also signs them out everywhere.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(userSchema), ...conflictResponse, ...errors },
  }),
  async (c) => c.json(await resetTwoFactor(ctx(c), c.req.valid("param").id), 200),
);

/* Public: accepting an invitation. */

router.use("/invitations/*", rateLimit("invitations", 30, 600));

router.openapi(
  createRoute({
    method: "get",
    path: "/invitations/{token}",
    tags,
    summary: "An invitation (public)",
    request: { params: invitationTokenParamSchema },
    responses: { 200: json(invitationInfoSchema), 404: errors[404], 422: errors[422] },
  }),
  async (c) => c.json(await getInvitationInfo(getDb(), c.req.valid("param").token), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/invitations/{token}/accept",
    tags,
    summary: "Accept a legacy password invitation (public)",
    request: { params: invitationTokenParamSchema, body: jsonBody(acceptInvitationSchema) },
    responses: {
      200: json(acceptInvitationResultSchema),
      404: errors[404],
      422: errors[422],
      ...conflictResponse,
    },
  }),
  async (c) => {
    const { email } = await acceptInvitation(getDb(), c.req.valid("param").token, c.req.valid("json"), {
      ip: clientIp(c),
      userAgent: c.req.header("user-agent") ?? null,
    });
    // Sign the person in: copy the session cookie of the sign-in onto this response.
    const response = await auth().api.signInEmail({
      body: { email, password: c.req.valid("json").password },
      headers: trustedAuthHeaders(c),
      asResponse: true,
    });
    for (const cookie of response.headers.getSetCookie()) c.header("set-cookie", cookie, { append: true });
    const body = (await response.json().catch(() => null)) as { twoFactorRedirect?: boolean } | null;
    return c.json({ ok: true as const, twoFactorRedirect: Boolean(body?.twoFactorRedirect) }, 200);
  },
);

export default router;
