import { moduleParams, moduleChange, moduleSettingsSchema } from "@crm/shared/api/modules";
import { changeModule, readModules } from "../../core/modules";
import { requireSuperadmin } from "../../core/context";
import { createRoute } from "@hono/zod-openapi";
import { settingsResponseSchema, updateSettingsSchema } from "@crm/shared/api/settings";
import { createRouter, errors, json, jsonBody, authenticated } from "../../http/openapi";
import { ctx } from "../../http/context";
import { getOrganizationSettings, updateOrganizationSettings } from "./service";

/** REST routes of the settings module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Settings"];

router.openapi(
  createRoute({
    method: "get",
    path: "/settings",
    tags,
    summary: "Organization settings (administrators)",
    security: authenticated,
    responses: { 200: json(settingsResponseSchema), ...errors },
  }),
  async (c) => c.json(await getOrganizationSettings(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/settings",
    tags,
    summary: "Change organization settings (administrators)",
    description: "Partial: only the given keys change. Unknown keys and invalid values answer 422 per key.",
    security: authenticated,
    request: { body: jsonBody(updateSettingsSchema) },
    responses: { 200: json(settingsResponseSchema), ...errors },
  }),
  async (c) => c.json(await updateOrganizationSettings(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/modules",
    tags,
    summary: "List optional modules (superadmins)",
    security: [{ session: [] }],
    responses: { 200: json(moduleSettingsSchema), ...errors },
  }),
  async (c) => {
    const context = ctx(c);
    requireSuperadmin(context);
    return c.json(await readModules(context.db), 200);
  },
);

router.openapi(
  createRoute({
    method: "put",
    path: "/modules/{name}",
    tags,
    summary: "Turn a module on or off (superadmins)",
    security: [{ session: [] }],
    request: { params: moduleParams, body: jsonBody(moduleChange) },
    responses: { 200: json(moduleSettingsSchema), ...errors },
  }),
  async (c) =>
    c.json(await changeModule(ctx(c), c.req.valid("param").name, c.req.valid("json").enabled), 200),
);

export default router;
