import type { ServerErrorStatusCode } from "hono/utils/http-status";
import type { UpdateChannel, UpdatesResponse } from "@crm/shared/api/updates";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { config } from "../../config";
import { callUpdater, type UpdaterCall, type UpdaterResult } from "./client";

/**
 * In-app updates for administrators
 * (https://github.com/meldgrove/updater#the-apps-update-button): the routes
 * pass the updater's status on, together with the CRM's own version. A
 * refusal of the updater (4xx) answers 409 with its message and the latest
 * status; a failure of the updater (5xx) keeps its status code, so that the
 * button never takes it for a refusal (the request may have been taken); an
 * updater that does not answer, 200 with `reachable: false`.
 */
export type UpdatesResult = { status: 200 | 202 | 409 | ServerErrorStatusCode; body: UpdatesResponse };

function response(result: UpdaterResult): UpdatesResponse {
  return {
    app: { version: config().APP_VERSION ?? null },
    reachable: result.kind !== "unreachable",
    updater: result.kind === "ok" ? result.status : null,
    error: result.kind === "ok" ? null : result.error,
  };
}

async function run(ctx: ServiceContext, call: UpdaterCall, success: 200 | 202 = 200): Promise<UpdatesResult> {
  requireAdmin(ctx);
  const result = await callUpdater(call);
  if (result.kind !== "refused" || call.call === "status") {
    return { status: result.kind === "ok" ? success : 200, body: response(result) };
  }
  // A failure of the updater stays one; an answer it took (2xx) that is not a status stays taken.
  if (result.code >= 500) return { status: result.code as ServerErrorStatusCode, body: response(result) };
  if (result.code < 300) return { status: success, body: response(result) };
  // Refused: answer with the updater's reason and its current status.
  const latest = await callUpdater({ call: "status" });
  return {
    status: 409,
    body: { ...response(latest), reachable: true, error: result.error },
  };
}

/** The updater's status as it is now (no network on the updater's side). */
export function getUpdates(ctx: ServiceContext) {
  return run(ctx, { call: "status" });
}

/** Asks the updater to check for new versions now (up to 30 seconds). */
export function checkUpdates(ctx: ServiceContext) {
  return run(ctx, { call: "check" });
}

/** Asks the updater to install `version` now; it answers 202 and installs in the background. */
export async function installUpdate(ctx: ServiceContext, version: string) {
  const result = await run(ctx, { call: "install", version }, 202);
  if (result.status === 202) {
    await audit(ctx.db, ctx, {
      category: "security",
      action: "update.install_requested",
      entityType: "updates",
      changes: { version, from: result.body.updater?.installed ?? result.body.app.version },
    });
  }
  return result;
}

/** Switches the updater to another channel; it checks at once. */
export async function setUpdateChannel(ctx: ServiceContext, channel: UpdateChannel) {
  const result = await run(ctx, { call: "channel", channel });
  if (result.status === 200 && result.body.updater) {
    await audit(ctx.db, ctx, {
      category: "security",
      action: "update.channel_changed",
      entityType: "updates",
      changes: { channel },
    });
  }
  return result;
}
