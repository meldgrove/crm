import { createRoute, z } from "@hono/zod-openapi";
import { SHAREABLE_TYPES } from "@crm/shared/entities";
import { bulkResultSchema } from "@crm/shared/api/records";
import {
  bulkSharingInputSchema,
  sharePrincipalSchema,
  sharePrincipalsQuerySchema,
  sharingInputSchema,
  sharingSchema,
} from "@crm/shared/api/sharing";
import { authenticated, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { bulkShare, getSharing, listSharePrincipals, replaceSharing } from "./service";

/** REST routes of record sharing, mounted under /api/v1. */
const router = createRouter();
const tags = ["Sharing"];
const typeParams = z.object({ entityType: z.enum(SHAREABLE_TYPES) });
const recordParams = typeParams.extend({ id: z.uuid() });

router.openapi(
  createRoute({
    method: "get",
    path: "/sharing/principals",
    tags,
    summary: "People, teams and (administrators) API keys to share with",
    security: authenticated,
    request: { query: sharePrincipalsQuerySchema },
    responses: { 200: json(z.array(sharePrincipalSchema)), ...errors },
  }),
  async (c) => c.json(await listSharePrincipals(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/sharing/{entityType}/{id}",
    tags,
    summary: "Owner, team and grants of a record",
    security: authenticated,
    request: { params: recordParams },
    responses: { 200: json(sharingSchema), ...errors },
  }),
  async (c) => {
    const { entityType, id } = c.req.valid("param");
    return c.json(await getSharing(ctx(c), entityType, id), 200);
  },
);

router.openapi(
  createRoute({
    method: "put",
    path: "/sharing/{entityType}/{id}",
    tags,
    summary: "Replace the grants of a record (manage access)",
    security: authenticated,
    request: { params: recordParams, body: jsonBody(sharingInputSchema) },
    responses: { 200: json(sharingSchema), ...errors },
  }),
  async (c) => {
    const { entityType, id } = c.req.valid("param");
    return c.json(await replaceSharing(ctx(c), entityType, id, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/sharing/{entityType}/bulk",
    tags,
    summary: "Add grants to each selected record you manage",
    security: authenticated,
    request: { params: typeParams, body: jsonBody(bulkSharingInputSchema) },
    responses: { 200: json(bulkResultSchema), ...errors },
  }),
  async (c) => c.json(await bulkShare(ctx(c), c.req.valid("param").entityType, c.req.valid("json")), 200),
);

export default router;
