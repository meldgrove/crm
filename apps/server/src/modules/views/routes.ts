import { createRoute, z } from "@hono/zod-openapi";
import { RECORD_TYPES } from "@crm/shared/entities";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  savedViewInputSchema,
  savedViewPatchSchema,
  savedViewSchema,
  savedViewsQuerySchema,
} from "@crm/shared/api/views";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { clearDefaultView, createView, deleteView, listViews, setDefaultView, updateView } from "./service";

/** REST routes of saved views, mounted under /api/v1. */
const router = createRouter();
const tags = ["Saved views"];

router.openapi(
  createRoute({
    method: "get",
    path: "/views",
    tags,
    summary: "Your saved views of a list and the shared ones",
    security: authenticated,
    request: { query: savedViewsQuerySchema },
    responses: { 200: json(z.array(savedViewSchema)), ...errors },
  }),
  async (c) => c.json(await listViews(ctx(c), c.req.valid("query").entityType), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/views",
    tags,
    summary: "Save a view",
    security: authenticated,
    request: { body: jsonBody(savedViewInputSchema) },
    responses: { 200: json(savedViewSchema), ...errors },
  }),
  async (c) => c.json(await createView(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/views/default/{entityType}",
    tags,
    summary: "Stop using a default view for a list",
    security: authenticated,
    request: { params: z.object({ entityType: z.enum(RECORD_TYPES) }) },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await clearDefaultView(ctx(c), c.req.valid("param").entityType);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/views/{id}",
    tags,
    summary: "Change a saved view (owner or administrator)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(savedViewPatchSchema) },
    responses: { 200: json(savedViewSchema), ...errors },
  }),
  async (c) => c.json(await updateView(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/views/{id}",
    tags,
    summary: "Delete a saved view (owner or administrator)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteView(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "put",
    path: "/views/{id}/default",
    tags,
    summary: "Make a view your default for its list",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(savedViewSchema), ...errors },
  }),
  async (c) => c.json(await setDefaultView(ctx(c), c.req.valid("param").id), 200),
);

export default router;
