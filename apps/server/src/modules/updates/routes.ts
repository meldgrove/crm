import { createRoute, z } from "@hono/zod-openapi";
import { SELECTABLE_CHANNELS } from "@meldgrove/ui/updates/core";
import type { Context } from "hono";
import type { ServerErrorStatusCode } from "hono/utils/http-status";
import { createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import type { AppEnv } from "../../http/env";
import { checkUpdates, getUpdates, installUpdate, setUpdateChannel, type UpdatesResult } from "./service";

/**
 * In-app updates (docs/deployment.md, Automatic updates), mounted under
 * /api/v1. Signed-in superadmins only; API keys can never use them. The
 * answers come from @meldgrove/ui (./service.ts).
 */
const router = createRouter();
const tags = ["Updates"];
const security = [{ session: [] }];
const description =
  "Answers 200 with `reachable: false` when no update service answers at UPDATER_URL, " +
  "409 with the service's reason in `error` and its latest status when it refuses, " +
  "and passes on the service's own failures (5xx), with the reason in `error`.";

/** For the OpenAPI document only: the answer is @meldgrove/ui's `UpdatesResponse`. */
const updatesResponseSchema = z
  .object({
    /** The running CRM; `version` is null for images built from source and in development. */
    app: z.object({ version: z.string().nullable() }),
    /** False: no update service answers at UPDATER_URL, or UPDATER_URL is empty. */
    reachable: z.boolean(),
    connectionError: z.string().optional(),
    updater: z
      .looseObject({})
      .nullable()
      .describe("The update service's status (https://github.com/meldgrove/updater#the-apps-update-button)."),
    /** Why the update service refused or could not be reached. */
    error: z.string().nullable(),
  })
  .meta({ id: "UpdatesResponse" });

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const installUpdateSchema = z.union([
  z.strictObject({
    version: z
      .string()
      .max(100)
      .regex(/^\d+\.\d+\.\d+$/),
  }),
  z.strictObject({
    version: z
      .string()
      .max(100)
      .regex(/^\d+\.\d+\.\d+-rc\.\d+$/),
    source: z.literal("unstable"),
    digest,
  }),
  z.strictObject({
    version: z
      .string()
      .max(100)
      .regex(/^\d+\.\d+\.\d+-main\.\d+$/),
    source: z.literal("main"),
    digest,
  }),
]);
const updateChannelSchema = z.strictObject({ channel: z.enum(SELECTABLE_CHANNELS) });

const responses = {
  200: json(updatesResponseSchema),
  ...errors,
  409: json(updatesResponseSchema, "The update service refused; `error` says why"),
  "5XX": json(updatesResponseSchema, "The update service failed; `error` says why"),
} as const;

/** 200; 409 with the reason when the update service refused; its own 5xx when it failed. Never cached. */
function reply(c: Context<AppEnv>, result: UpdatesResult) {
  c.header("cache-control", "no-store");
  if (result.status === 409) return c.json(result.body, 409);
  if (result.status >= 500) return c.json(result.body, result.status as ServerErrorStatusCode);
  return c.json(result.body, 200);
}

router.openapi(
  createRoute({
    method: "get",
    path: "/updates",
    tags,
    summary: "Version, update channel and available updates (superadmins)",
    description: "The status of the update service as it is now; it does not check for new versions.",
    security,
    responses,
  }),
  async (c) => reply(c, await getUpdates(ctx(c))),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/updates/check",
    tags,
    summary: "Check for updates now (superadmins)",
    description: `Takes up to 40 seconds. ${description}`,
    security,
    responses,
  }),
  async (c) => reply(c, await checkUpdates(ctx(c))),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/updates/install",
    tags,
    summary: "Install an available update now (superadmins)",
    description:
      "One-time main and Unstable installations require the offered source, version and full digest. Answers 202 when the update service accepted it; it installs in the background, and the CRM " +
      `restarts. Poll GET /updates for progress. ${description}`,
    security,
    request: { body: jsonBody(installUpdateSchema) },
    responses: {
      200: json(updatesResponseSchema),
      202: json(updatesResponseSchema, "Accepted; the installation runs"),
      ...errors,
      409: json(updatesResponseSchema, "The update service refused; `error` says why"),
      "5XX": json(updatesResponseSchema, "The update service failed; the installation may have started"),
    },
  }),
  async (c) => {
    const result = await installUpdate(ctx(c), c.req.valid("json"));
    if (result.status !== 202) return reply(c, result);
    c.header("cache-control", "no-store");
    return c.json(result.body, 202);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/updates/channel",
    tags,
    summary: "Choose the update channel (superadmins)",
    description: `Save a mode from the updater's channels list. Manual mode keeps checks and requires a click to install. ${description}`,
    security,
    request: { body: jsonBody(updateChannelSchema) },
    responses,
  }),
  async (c) => reply(c, await setUpdateChannel(ctx(c), c.req.valid("json").channel)),
);

export default router;
