import { createRoute } from "@hono/zod-openapi";
import { searchQuerySchema, searchResponseSchema } from "@crm/shared/api/search";
import { authenticated, createRouter, errors, json } from "../../http/openapi";
import { ctx } from "../../http/context";
import { globalSearch } from "./service";

/** REST routes of global search, mounted under /api/v1. */
const router = createRouter();

router.openapi(
  createRoute({
    method: "get",
    path: "/search",
    tags: ["Search"],
    summary: "Search contacts, organizations, deals, events, meetings and segments you can read",
    security: authenticated,
    request: { query: searchQuerySchema },
    responses: { 200: json(searchResponseSchema), ...errors },
  }),
  async (c) => c.json(await globalSearch(ctx(c), c.req.valid("query")), 200),
);

export default router;
