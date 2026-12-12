import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createRoute } from "@hono/zod-openapi";
import { switchCommand, switchResult, switchStatus } from "@crm/shared/api/switcher";
import { requireUser } from "../../core/context";
import { ctx } from "../../http/context";
import type { AppEnv } from "../../http/env";
import { forbidden } from "../../http/errors";
import { createRouter, errors, json, jsonBody } from "../../http/openapi";
import { rateLimit } from "../../http/rate-limit";
import { command, receive, status } from "./service";

const api = createRouter();
function session(c: Context<AppEnv>) {
  const person = requireUser(ctx(c));
  if (!person.sessionId || person.via) throw forbidden();
  return person.sessionId;
}
api.use("/switcher", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
const staff = { path: "/switcher", tags: ["Account"], security: [{ session: [] }] };
api.openapi(
  createRoute({
    ...staff,
    method: "get",
    summary: "Check the app switcher for this session",
    responses: { 200: json(switchStatus), ...errors },
  }),
  async (c) => c.json(await status(session(c)), 200),
);
api.openapi(
  createRoute({
    ...staff,
    method: "post",
    summary: "Review, change or remove the app link for this session",
    request: { body: jsonBody(switchCommand) },
    responses: { 200: json(switchResult), ...errors },
  }),
  async (c) => c.json(await command(session(c), c.req.valid("json")), 200),
);
export default api;

export const switcherHooks = new Hono<AppEnv>();
switcherHooks.post("/", bodyLimit({ maxSize: 2048 }), rateLimit("app-switch", 1200, 60), async (c) => {
  c.header("Cache-Control", "private, no-store");
  if (
    c.req.header("origin") ||
    c.req.header("cookie") ||
    !c.req.header("content-type")?.startsWith("application/json")
  )
    throw forbidden();
  return c.json(
    await receive(
      c.req.header("x-meldgrove-origin"),
      c.req.header("x-meldgrove-destination"),
      await c.req.json().catch(() => null),
    ),
  );
});
