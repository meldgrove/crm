import { createRoute } from "@hono/zod-openapi";
import { dashboardSchema } from "@crm/shared/api/dashboard";
import { authenticated, createRouter, errors, json } from "../../http/openapi";
import { ctx } from "../../http/context";
import { dashboard } from "./service";

/** REST routes of the dashboard module, mounted under /api/v1. */
const router = createRouter();

router.openapi(
  createRoute({
    method: "get",
    path: "/dashboard",
    tags: ["Dashboard"],
    summary: "The start page of the signed-in person",
    description:
      "Counts, your open deals, the first active pipeline, your upcoming meetings, upcoming events, recent activity and your records. Only records you can read. Signed-in people only.",
    security: authenticated,
    responses: { 200: json(dashboardSchema), ...errors },
  }),
  async (c) => c.json(await dashboard(ctx(c)), 200),
);

export default router;
