import { createUpdatesHandler, type UpdatesAction } from "@meldgrove/ui/updates/server";
import type { UpdateChannel, UpdatesResponse } from "@meldgrove/ui/updates/core";
import { requireSuperadmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { config } from "../../config";
import { logger } from "../../logger";

/**
 * In-app updates for superadmins (docs/deployment.md, Automatic updates).
 * The four routes of the updater contract come from @meldgrove/ui: it asks
 * the update service at UPDATER_URL with UPDATER_TOKEN and answers as the
 * update button expects (a refusal is a 409 with the reason, a failure of the
 * update service keeps its 5xx, no answer is 200 with `reachable: false`).
 * The CRM adds the superadmin check and the audit entries.
 */
export type UpdatesResult = { status: number; body: UpdatesResponse };

const updates = createUpdatesHandler(() => {
  const { UPDATER_URL, UPDATER_TOKEN, APP_VERSION } = config();
  return { url: UPDATER_URL, token: UPDATER_TOKEN, appVersion: APP_VERSION ?? null, logger };
});

/** Asks the update service; `body` is the JSON body the route already validated. */
async function ask(action: UpdatesAction, body?: object): Promise<UpdatesResult> {
  const request =
    body &&
    new Request(`${config().APP_URL}/api/v1/updates/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const response = await updates.respond(action, request);
  return { status: response.status, body: (await response.json()) as UpdatesResponse };
}

/** The update service's status as it is now (no network on its side). */
export function getUpdates(ctx: ServiceContext) {
  requireSuperadmin(ctx);
  return ask("status");
}

/** Asks the update service to check for new versions now (up to 35 seconds). */
export function checkUpdates(ctx: ServiceContext) {
  requireSuperadmin(ctx);
  return ask("check");
}

/** Asks the update service to install `version` now; 202 when it took it (it installs in the background). */
export async function installUpdate(
  ctx: ServiceContext,
  offer: { version: string; source?: "unstable" | "main"; digest?: string },
) {
  requireSuperadmin(ctx);
  const result = await ask("install", offer);
  if (result.status === 202) {
    await audit(ctx.db, ctx, {
      category: "security",
      action: "update.install_requested",
      entityType: "updates",
      changes: { ...offer, from: result.body.updater?.installed ?? result.body.app.version },
    });
  }
  return result;
}

/** Switches the update service to another channel; it checks at once. */
export async function setUpdateChannel(ctx: ServiceContext, channel: UpdateChannel) {
  requireSuperadmin(ctx);
  const result = await ask("channel", { channel });
  // A 200 with an error is no switch: the service did not answer in time, or not at all.
  if (result.status === 200 && result.body.updater?.channel === channel && result.body.error === null) {
    await audit(ctx.db, ctx, {
      category: "security",
      action: "update.channel_changed",
      entityType: "updates",
      changes: { channel },
    });
  }
  return result;
}
