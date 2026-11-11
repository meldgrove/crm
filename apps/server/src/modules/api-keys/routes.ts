import { createRoute } from "@hono/zod-openapi";
import { idParamSchema } from "@crm/shared/api/common";
import {
  apiKeyListSchema,
  apiKeySchema,
  createApiKeySchema,
  createdApiKeySchema,
  updateApiKeySchema,
} from "@crm/shared/api/api-keys";
import { createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { createApiKey, listApiKeys, revokeApiKey, updateApiKey } from "./service";

/**
 * API key administration (docs/api.md), mounted under /api/v1.
 * Administrators only; API keys can never manage keys.
 */
const router = createRouter();
const tags = ["API keys"];
const security = [{ session: [] }];

router.openapi(
  createRoute({
    method: "get",
    path: "/api-keys",
    tags,
    summary: "List API keys",
    security,
    responses: { 200: json(apiKeyListSchema), ...errors },
  }),
  async (c) => c.json(await listApiKeys(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/api-keys",
    tags,
    summary: "Create an API key (returns its token once)",
    description:
      "`expiresAt` defaults to one year from now; send `null` for a key that never expires. " +
      "Roles: viewer, member or manager.",
    security,
    request: { body: jsonBody(createApiKeySchema) },
    responses: { 200: json(createdApiKeySchema), ...errors },
  }),
  async (c) => c.json(await createApiKey(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/api-keys/{id}",
    tags,
    summary: "Rename an API key or change its description",
    security,
    request: { params: idParamSchema, body: jsonBody(updateApiKeySchema) },
    responses: { 200: json(apiKeySchema), ...errors },
  }),
  async (c) => c.json(await updateApiKey(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/api-keys/{id}/revoke",
    tags,
    summary: "Revoke an API key (immediately and for good)",
    security,
    request: { params: idParamSchema },
    responses: { 200: json(apiKeySchema), ...errors },
  }),
  async (c) => c.json(await revokeApiKey(ctx(c), c.req.valid("param").id), 200),
);

export default router;
