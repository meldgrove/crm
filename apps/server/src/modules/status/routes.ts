import { createRoute } from "@hono/zod-openapi";
import { statusSchema } from "@crm/shared/api/status";
import { createRouter, errors, json, authenticated } from "../../http/openapi";
import { ctx } from "../../http/context";
import { getStatus } from "./service";

/** REST routes of the status module, mounted under /api/v1. */
const router = createRouter();

router.openapi(
  createRoute({
    method: "get",
    path: "/status",
    tags: ["Status"],
    summary: "Health of the installation (administrators)",
    description:
      "Release version, database latency, migrations, background jobs per task, schedules, message queues and configuration presence. Never shows secrets.",
    security: authenticated,
    responses: { 200: json(statusSchema), ...errors },
  }),
  async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await getStatus(ctx(c)), 200);
  },
);

export default router;
