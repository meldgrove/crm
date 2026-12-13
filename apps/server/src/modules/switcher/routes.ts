import { requireUser } from "../../core/context";
import { ctx } from "../../http/context";
import { createRouter, json, errors, jsonBody } from "../../http/openapi";
import { createRoute } from "@hono/zod-openapi";
import { forbidden } from "../../http/errors";
import { rateLimit } from "../../http/rate-limit";
import { switchCommand, switchStatus, switchResult, pairSettings } from "@crm/shared/api/switcher";
import { audit } from "../../core/audit";
import { getDb } from "../../db/client";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { config } from "../../config";
import { getPool } from "../../db/client";
import { switchIdentity, switchAccess } from "../../switch-access";
import type { AppEnv } from "../../http/env";
import { switcher } from "./service";
function links() {
  const cfg = config();
  return switcher(
    getPool(),
    {
      app: "crm",
      origin: cfg.APP_URL,
      hub: cfg.HUB_ORIGIN,
      issuer: cfg.OIDC_ISSUER ?? "",
      key: cfg.AUTH_SECRET,
    },
    switchAccess,
  );
}
export const switcherHooks = new Hono<AppEnv>();
switcherHooks.post("/", bodyLimit({ maxSize: 2048 }), rateLimit("app-switch", 1200, 60), async (c) => {
  c.header("Cache-Control", "no-store");
  if (
    c.req.header("origin") ||
    c.req.header("cookie") ||
    !c.req.header("content-type")?.startsWith("application/json")
  )
    return c.json({ ok: false }, 403);
  const result = await links().receive(
    c.req.header("x-meldgrove-origin"),
    c.req.header("x-meldgrove-destination"),
    await c.req.json().catch(() => null),
  );
  return result ? c.json(result) : c.json({ ok: false }, 403);
});
const api = createRouter();
api.use("/switcher*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
const staff = { path: "/switcher", tags: ["Account"], security: [{ session: [] }] };
api.openapi(
  createRoute({
    ...staff,
    method: "get",
    summary: "List accessible apps",
    responses: { 200: json(switchStatus), ...errors },
  }),
  async (c) => {
    const actor = requireUser(ctx(c));
    if (!actor.sessionId || actor.via) throw forbidden();
    return c.json(
      { applications: actor.oidc ? await links().list(await switchIdentity(actor.id)) : [] },
      200,
    );
  },
);
api.openapi(
  createRoute({
    ...staff,
    path: "/switcher/settings",
    method: "get",
    summary: "Show the Hub connection",
    responses: { 200: json(pairSettings), ...errors },
  }),
  async (c) => {
    const actor = requireUser(ctx(c));
    if (!actor.oidc || !actor.sessionId || actor.via || actor.role !== "superadmin") throw forbidden();
    return c.json({ peers: await links().status() }, 200);
  },
);
api.openapi(
  createRoute({
    ...staff,
    method: "post",
    summary: "Manage the Hub connection",
    request: { body: jsonBody(switchCommand) },
    responses: { 200: json(switchResult), ...errors },
  }),
  async (c) => {
    const context = ctx(c);
    const actor = requireUser(context);
    if (!actor.oidc || !actor.sessionId || actor.via || actor.role !== "superadmin") throw forbidden();
    const result = await links().change(await switchIdentity(actor.id), c.req.valid("json"));
    if (!result) throw forbidden();
    await audit(getDb(), context, {
      action: "switcher." + result.action,
      entityType: "application",
      changes: { app: "hub" },
      category: "security",
    });
    return c.json(result, 200);
  },
);
export default api;
