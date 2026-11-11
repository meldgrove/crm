import { createRoute, z } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  createWebhookSchema,
  updateWebhookSchema,
  webhookDeliveryDetailSchema,
  webhookDeliveryListQuerySchema,
  webhookDeliveryListSchema,
  webhookDeliverySchema,
  webhookListSchema,
  webhookSchema,
  webhookWithSecretSchema,
} from "@crm/shared/api/webhooks";
import { conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  createWebhook,
  deleteWebhook,
  enableWebhook,
  getDelivery,
  getWebhook,
  listDeliveries,
  listWebhooks,
  redeliver,
  rotateWebhookSecret,
  sendTestEvent,
  updateWebhook,
} from "./service";

/**
 * Automation webhooks (docs/webhooks.md), mounted under /api/v1.
 * Administrators only; API keys can never manage webhooks.
 */
const router = createRouter();
const tags = ["Webhooks"];
const security = [{ session: [] }];
const deliveryParamSchema = z.object({ deliveryId: z.uuid() });

router.openapi(
  createRoute({
    method: "get",
    path: "/webhooks",
    tags,
    summary: "List webhooks",
    security,
    responses: { 200: json(webhookListSchema), ...errors },
  }),
  async (c) => c.json(await listWebhooks(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/webhooks",
    tags,
    summary: "Create a webhook (returns its signing secret once)",
    security,
    request: { body: jsonBody(createWebhookSchema) },
    responses: { 200: json(webhookWithSecretSchema), ...errors },
  }),
  async (c) => c.json(await createWebhook(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/webhooks/{id}",
    tags,
    summary: "Get a webhook",
    security,
    request: { params: idParamSchema },
    responses: { 200: json(webhookSchema), ...errors },
  }),
  async (c) => c.json(await getWebhook(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/webhooks/{id}",
    tags,
    summary: "Change a webhook's name, URL, topics or pause it",
    security,
    request: { params: idParamSchema, body: jsonBody(updateWebhookSchema) },
    responses: { 200: json(webhookSchema), ...errors },
  }),
  async (c) => c.json(await updateWebhook(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/webhooks/{id}",
    tags,
    summary: "Delete a webhook and its delivery log",
    security,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteWebhook(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/webhooks/{id}/rotate-secret",
    tags,
    summary: "Replace the signing secret (returns the new secret once)",
    security,
    request: { params: idParamSchema },
    responses: { 200: json(webhookWithSecretSchema), ...errors },
  }),
  async (c) => c.json(await rotateWebhookSecret(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/webhooks/{id}/test",
    tags,
    summary: "Send a webhook.test event now and return the delivery",
    security,
    request: { params: idParamSchema },
    responses: { 200: json(webhookDeliverySchema), ...errors },
  }),
  async (c) => c.json(await sendTestEvent(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/webhooks/{id}/enable",
    tags,
    summary: "Turn a paused or disabled webhook back on and reset its failures",
    security,
    request: { params: idParamSchema },
    responses: { 200: json(webhookSchema), ...errors },
  }),
  async (c) => c.json(await enableWebhook(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/webhooks/{id}/deliveries",
    tags,
    summary: "A webhook's deliveries, newest first",
    security,
    request: { params: idParamSchema, query: webhookDeliveryListQuerySchema },
    responses: { 200: json(webhookDeliveryListSchema), ...errors },
  }),
  async (c) => c.json(await listDeliveries(ctx(c), c.req.valid("param").id, c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/webhooks/deliveries/{deliveryId}",
    tags,
    summary: "One delivery with its payload and the receiver's response",
    security,
    request: { params: deliveryParamSchema },
    responses: { 200: json(webhookDeliveryDetailSchema), ...errors },
  }),
  async (c) => c.json(await getDelivery(ctx(c), c.req.valid("param").deliveryId), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/webhooks/deliveries/{deliveryId}/redeliver",
    tags,
    summary: "Send a delivery again (same event id and body, new signature)",
    security,
    request: { params: deliveryParamSchema },
    responses: { 200: json(webhookDeliverySchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await redeliver(ctx(c), c.req.valid("param").deliveryId), 200),
);

export default router;
