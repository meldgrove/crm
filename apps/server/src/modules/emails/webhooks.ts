import { createRoute } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  deliveryEventsResultSchema,
  deliveryEventsSchema,
  inboundAcceptedSchema,
} from "@crm/shared/api/email";
import { apiErrorSchema } from "@crm/shared/api/common";
import { createRouter, json, jsonBody } from "../../http/openapi";
import type { AppEnv } from "../../http/env";
import { AppError } from "../../http/errors";
import { rateLimit } from "../../http/rate-limit";
import { getDb } from "../../db/client";
import { storeInbound } from "../../email/inbound/receive";
import { MAX_INBOUND_BYTES } from "../../email/inbound/mime";
import { applyDeliveryEvents } from "../../email/delivery-events";
import { accountForInboundSecret } from "../email-accounts/service";

/**
 * Webhooks of an email account, for mail servers and relays (no session):
 * `Authorization: Bearer <secret>` with the account's inbound secret.
 *
 * - `POST /inbound-email/{accountId}`: one raw message (`message/rfc822`, at
 *   most 10 MB) to log. Answers 202 once it is stored.
 * - `POST /email-events/{accountId}`: delivery events as JSON.
 */
const router = createRouter();
const tags = ["Email webhooks"];
const accountParam = z.object({ accountId: z.uuid() });

const verified = new WeakMap<Request, string>();

/** Checks the bearer secret before anything else (also before body validation). */
const requireSecret: MiddlewareHandler<AppEnv> = async (c, next) => {
  const match = /^\/api\/v1\/(?:inbound-email|email-events)\/([^/]+)$/.exec(c.req.path);
  const authorization = c.req.header("authorization") ?? "";
  const secret = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : null;
  const account = match ? await accountForInboundSecret(getDb(), match[1]!, secret) : null;
  if (!account) throw new AppError(401, "unauthorized", "Invalid account or secret");
  verified.set(c.req.raw, account.id);
  await next();
};

const unauthorized = {
  description: "Unknown account or wrong secret",
  content: { "application/json": { schema: apiErrorSchema } },
};
const webhookSecurity = [{ apiKey: [] }];

router.use("/inbound-email/*", rateLimit("email-webhook", 600, 60), requireSecret);
router.use("/email-events/*", rateLimit("email-webhook", 600, 60), requireSecret);

router.openapi(
  createRoute({
    method: "post",
    path: "/inbound-email/{accountId}",
    tags,
    summary: "Receive a raw message for email logging",
    description:
      "Post one message as it arrived (RFC 5322, `Content-Type: message/rfc822`), at most 10 MB, with `Authorization: Bearer <inbound secret>`. The message is stored and processed in the background; a message with a Message-ID the account already received is acknowledged as a duplicate.",
    security: webhookSecurity,
    request: {
      params: accountParam,
      body: { required: true, content: { "message/rfc822": { schema: z.string() } } },
    },
    responses: {
      202: json(inboundAcceptedSchema, "Stored for processing"),
      401: unauthorized,
      413: { description: "Larger than 10 MB", content: { "application/json": { schema: apiErrorSchema } } },
    },
  }),
  async (c) => {
    const accountId = verified.get(c.req.raw)!;
    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > MAX_INBOUND_BYTES)
      throw new AppError(413, "payload_too_large", "The message is larger than 10 MB");
    const raw = Buffer.from(await c.req.arrayBuffer());
    if (raw.length > MAX_INBOUND_BYTES)
      throw new AppError(413, "payload_too_large", "The message is larger than 10 MB");
    if (raw.length === 0) throw new AppError(400, "bad_request", "The message is empty");
    const db = getDb();
    const result = await db.transaction((tx) => storeInbound(tx, { accountId, raw, source: "webhook" }));
    return c.json(result, 202);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/email-events/{accountId}",
    tags,
    summary: "Report delivery events",
    description:
      "Delivery events of messages sent through this account: `delivered`, `bounce` (`bounceType` `hard` by default, or `soft`), `complaint`, `open`, `click`. A hard bounce or a complaint suppresses the address. With `messageId` the sent message (and its mailing recipient) is updated too.",
    security: webhookSecurity,
    request: { params: accountParam, body: jsonBody(deliveryEventsSchema) },
    responses: {
      200: json(deliveryEventsResultSchema),
      401: unauthorized,
      422: { description: "Invalid input", content: { "application/json": { schema: apiErrorSchema } } },
    },
  }),
  async (c) => {
    const accountId = verified.get(c.req.raw)!;
    const { events } = c.req.valid("json");
    return c.json(await applyDeliveryEvents(getDb(), accountId, events), 200);
  },
);

export default router;
