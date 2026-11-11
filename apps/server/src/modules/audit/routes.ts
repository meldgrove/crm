import { createRoute } from "@hono/zod-openapi";
import {
  auditListSchema,
  auditQuerySchema,
  historyPageSchema,
  historyParamSchema,
  historyQuerySchema,
} from "@crm/shared/api/audit";
import { createRouter, errors, json, authenticated } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listAudit } from "./service";
import { getRecordHistory } from "./history";

/** REST routes of the audit module, mounted under /api/v1. */
const router = createRouter();

router.openapi(
  createRoute({
    method: "get",
    path: "/audit",
    tags: ["Audit log"],
    summary: "Audit log entries, newest first (administrators)",
    description:
      "Filter by category (`record`, `security`), action (exact, or a prefix ending in `.` such as `user.`), entity, actor, subject user and time.",
    security: authenticated,
    request: { query: auditQuerySchema },
    responses: { 200: json(auditListSchema), ...errors },
  }),
  async (c) => c.json(await listAudit(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/records/{entityType}/{id}/history",
    tags: ["Audit log"],
    summary: "Change history of a record (administrators)",
    description:
      "Field changes with labels, option labels and resolved references. Retention may have removed older entries.",
    security: authenticated,
    request: { params: historyParamSchema, query: historyQuerySchema },
    responses: { 200: json(historyPageSchema), 400: errors[422], ...errors },
  }),
  async (c) => {
    const { entityType, id } = c.req.valid("param");
    return c.json(await getRecordHistory(ctx(c), entityType, id, c.req.valid("query")), 200);
  },
);

export default router;
