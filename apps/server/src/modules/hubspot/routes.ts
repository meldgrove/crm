import { createRoute } from "@hono/zod-openapi";
import { idParamSchema } from "@crm/shared/api/common";
import {
  hubSpotConnectSchema,
  hubSpotCatalogSchema,
  hubSpotStartSchema,
  hubSpotRunSchema,
  hubSpotPageSchema,
  hubSpotReportSchema,
} from "@crm/shared/api/hubspot";
import { ctx } from "../../http/context";
import { createRouter, errors, conflictResponse, json, jsonBody } from "../../http/openapi";
import { reportPage, inspectHubSpot, startHubSpot, latestRun, stopHubSpot } from "./service";

const router = createRouter();
const common = { tags: ["HubSpot"], security: [{ session: [] }] };

router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/hubspot/properties",
    summary: "Check the private app token and list extra properties",
    request: { body: jsonBody(hubSpotConnectSchema) },
    responses: { 200: json(hubSpotCatalogSchema), ...errors },
  }),
  async (c) => c.json(await inspectHubSpot(ctx(c), c.req.valid("json").token), 200),
);

router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/hubspot/imports",
    summary: "Start a one-time import of HubSpot companies and contacts",
    request: { body: jsonBody(hubSpotStartSchema) },
    responses: { 200: json(hubSpotRunSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await startHubSpot(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    ...common,
    method: "get",
    path: "/hubspot/imports/latest",
    summary: "Progress and a page of records for review from the latest HubSpot import",
    request: { query: hubSpotPageSchema },
    responses: { 200: json(hubSpotRunSchema.nullable()), ...errors },
  }),
  async (c) => c.json(await latestRun(ctx(c), c.req.valid("query").page), 200),
);

router.openapi(
  createRoute({
    ...common,
    method: "post",
    path: "/hubspot/imports/{id}/stop",
    summary: "Stop a HubSpot import and discard its token",
    request: { params: idParamSchema },
    responses: { 200: json(hubSpotRunSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await stopHubSpot(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    ...common,
    method: "get",
    path: "/hubspot/imports/{id}/report",
    summary:
      "Reconcile a finished HubSpot import, including skipped rows and subscription history (superadmins)",
    request: { params: idParamSchema, query: hubSpotPageSchema },
    responses: { 200: json(hubSpotReportSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await reportPage(ctx(c), c.req.valid("param").id, c.req.valid("query").page), 200);
  },
);

export default router;
