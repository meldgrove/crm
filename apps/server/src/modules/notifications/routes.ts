import { createRoute } from "@hono/zod-openapi";
import {
  markReadResultSchema,
  markReadSchema,
  notificationListQuerySchema,
  notificationListSchema,
  unreadCountSchema,
} from "@crm/shared/api/notifications";
import { createRouter, errors, json, jsonBody, authenticated } from "../../http/openapi";
import { ctx } from "../../http/context";
import { listNotifications, markRead, unreadCount } from "./service";

/** REST routes of the notifications module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Notifications"];
const description = "Notifications belong to signed-in people; API keys have none (403).";

router.openapi(
  createRoute({
    method: "get",
    path: "/notifications",
    tags,
    summary: "Your notifications",
    description: `Newest first; pass \`nextCursor\` as \`cursor\` for the next page. ${description}`,
    security: authenticated,
    request: { query: notificationListQuerySchema },
    responses: { 200: json(notificationListSchema), ...errors },
  }),
  async (c) => c.json(await listNotifications(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/notifications/unread-count",
    tags,
    summary: "Number of your unread notifications",
    description,
    security: authenticated,
    responses: { 200: json(unreadCountSchema), ...errors },
  }),
  async (c) => c.json(await unreadCount(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/notifications/read",
    tags,
    summary: "Mark notifications as read",
    description: `\`{ "ids": [...] }\` marks those, \`{ "all": true }\` marks every one. ${description}`,
    security: authenticated,
    request: { body: jsonBody(markReadSchema) },
    responses: { 200: json(markReadResultSchema), ...errors },
  }),
  async (c) => c.json(await markRead(ctx(c), c.req.valid("json")), 200),
);

export default router;
