import { changeDueSchema, myFollowUpsSchema } from "@crm/shared/api/follow-ups";
import { myFollowUps, saveFollowUp } from "../follow-ups/service";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createRoute } from "@hono/zod-openapi";
import { apiErrorSchema, idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  hubConnectionsSchema,
  hubConsentSchema,
  hubDecisionSchema,
  hubLookupSchema,
  hubRedirectSchema,
  hubResultsSchema,
} from "@crm/shared/api/hub";
import { config } from "../../config";
import { getDb } from "../../db/client";
import { ctx } from "../../http/context";
import type { AppEnv } from "../../http/env";
import { badRequest, notFound, tooManyRequests, unauthorized } from "../../http/errors";
import { createRouter, errors, json, jsonBody } from "../../http/openapi";
import { consumeRateLimit, rateLimit } from "../../http/rate-limit";
import {
  authorization,
  callback,
  COMBINED,
  FOLLOW_UP_SCOPE,
  revocation,
  SCOPE,
  tokenRequest,
} from "./protocol";
import {
  beginConsent,
  consentDetails,
  decideConsent,
  disconnect,
  issueTokens,
  listConnections,
  lookupAccess,
  lookupContacts,
  revokeToken,
} from "./service";

// OAuth parameters must occur exactly once and only in the expected location.
function parameters(values: URLSearchParams) {
  const fields = Object.fromEntries(values);
  return Object.keys(fields).length === values.size ? fields : null;
}

async function form(c: Context<AppEnv>) {
  if (
    new URL(c.req.url).search ||
    c.req.header("authorization") !== undefined ||
    c.req.header("cookie") !== undefined ||
    c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded"
  )
    return null;
  return parameters(new URLSearchParams(await c.req.text()));
}

export const oauth = new Hono<AppEnv>();
oauth.use("*", bodyLimit({ maxSize: 8192 }), rateLimit("hub-oauth", 120, 60));
oauth.get("/authorize", async (c) => {
  const origin = config().HUB_ORIGIN;
  if (!origin) throw notFound();
  const result = authorization.safeParse(parameters(new URL(c.req.url).searchParams));
  if (!result.success || result.data.redirect_uri !== callback(origin))
    return c.json({ error: "invalid_request" }, 400);
  const path = await beginConsent(
    origin,
    result.data.state,
    result.data.code_challenge,
    result.data.scope === COMBINED,
  );
  return c.redirect(config().APP_URL + path);
});
oauth.post("/token", async (c) => {
  const result = tokenRequest.safeParse(await form(c));
  if (!result.success) return c.json({ error: "invalid_request" }, 400);
  const tokens = await issueTokens(result.data);
  if (!tokens) return c.json({ error: "invalid_grant" }, 400);
  return c.json(tokens);
});
oauth.post("/revoke", async (c) => {
  const result = revocation.safeParse(await form(c));
  if (!result.success) return c.json({ error: "invalid_request" }, 400);
  await revokeToken(result.data.token);
  return c.body(null, 200);
});

// These endpoints are intentionally outside session/API key authentication
// and API-key idempotency. Only a scoped access token is accepted.
export const lookup = createRouter();
lookup.use("*", bodyLimit({ maxSize: 4096 }), rateLimit("hub-lookup", 600, 60), async (c, next) => {
  await next();
  if (c.res.status === 401) c.header("WWW-Authenticate", 'Bearer realm="hub"');
});
const delegated = {
  tags: ["Hub"],
  security: [{ hubGrant: [SCOPE] }],
  description:
    "The registered Hub client uses an authorization code with S256 PKCE. Sessions and API keys are not accepted.",
};
const lookupErrors = {
  ...errors,
  400: json(apiErrorSchema, "Unexpected query string or malformed request"),
  401: json(apiErrorSchema, "Invalid or expired Hub access token"),
  413: json(apiErrorSchema, "Payload too large"),
  429: json(apiErrorSchema, "Rate limit reached"),
};

async function access(c: Context<AppEnv>, needsFollowUps = false) {
  if (new URL(c.req.url).search) throw badRequest("Send contact names in the request body");
  const token = /^Bearer +(hub_at_[A-Za-z0-9_-]{43})$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (!token || c.req.header("cookie") !== undefined) throw unauthorized();
  const principal = await lookupAccess(token, needsFollowUps);
  const limit = await consumeRateLimit(getDb(), "hub-person:" + principal.id, 60, 60);
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    throw tooManyRequests();
  }
  return principal;
}

lookup.openapi(
  createRoute({
    ...delegated,
    method: "get",
    path: "/contacts/access",
    summary: "Check Hub lookup permission without reading a contact",
    responses: { 204: { description: "Lookup allowed" }, ...lookupErrors },
  }),
  async (c) => {
    await access(c);
    return c.body(null, 204);
  },
);

lookup.openapi(
  createRoute({
    ...delegated,
    method: "post",
    path: "/contacts/search",
    summary: "Look up up to ten visible contacts by name",
    request: { body: jsonBody(hubLookupSchema) },
    responses: { 200: json(hubResultsSchema), ...lookupErrors },
  }),
  async (c) => {
    const principal = await access(c);
    return c.json({ contacts: await lookupContacts(principal, c.req.valid("json").query) }, 200);
  },
);

const personalActions = {
  ...delegated,
  path: "/follow-ups",
  security: [{ hubGrant: [FOLLOW_UP_SCOPE] }],
};
lookup.openapi(
  createRoute({
    ...personalActions,
    method: "get",
    summary: "List the connected person’s own follow-ups",
    responses: { 200: json(myFollowUpsSchema), ...lookupErrors },
  }),
  async (c) => c.json(await myFollowUps({ db: getDb(), principal: await access(c, true) }), 200),
);
lookup.openapi(
  createRoute({
    ...personalActions,
    method: "post",
    summary: "Complete or reschedule one of your follow-ups",
    request: { body: jsonBody(changeDueSchema) },
    responses: { 200: json(okSchema), ...lookupErrors },
  }),
  async (c) => {
    const principal = await access(c, true);
    const input = c.req.valid("json");
    await saveFollowUp({ db: getDb(), principal }, input, input);
    return c.json({ ok: true as const }, 200);
  },
);

const account = createRouter();
const personal = { tags: ["Account"], security: [{ session: [] }] };
account.openapi(
  createRoute({
    ...personal,
    method: "get",
    path: "/me/hub/consent/{id}",
    summary: "Review a pending Hub connection",
    request: { params: idParamSchema },
    responses: { 200: json(hubConsentSchema), ...errors },
  }),
  async (c) => c.json(await consentDetails(ctx(c), c.req.valid("param").id), 200),
);

account.openapi(
  createRoute({
    ...personal,
    method: "post",
    path: "/me/hub/consent",
    summary: "Approve or decline a Hub connection",
    request: { body: jsonBody(hubDecisionSchema) },
    responses: { 200: json(hubRedirectSchema), ...errors },
  }),
  async (c) => c.json(await decideConsent(ctx(c), c.req.valid("json")), 200),
);

account.openapi(
  createRoute({
    ...personal,
    method: "get",
    path: "/me/hub",
    summary: "List your Hub connections",
    responses: { 200: json(hubConnectionsSchema), ...errors },
  }),
  async (c) => c.json(await listConnections(ctx(c, { allowPendingEnrollment: true })), 200),
);

account.openapi(
  createRoute({
    ...personal,
    method: "delete",
    path: "/me/hub/{id}",
    summary: "Revoke one of your Hub connections",
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await disconnect(ctx(c, { allowPendingEnrollment: true }), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

export default account;
