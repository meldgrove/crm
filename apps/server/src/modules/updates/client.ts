import { updaterStatusSchema, type UpdaterStatus } from "@crm/shared/api/updates";
import { config } from "../../config";
import { logger } from "../../logger";

/**
 * A client for the HTTP API of the Meldgrove Updater
 * (https://github.com/meldgrove/updater#the-apps-update-button).
 * The updater runs next to the CRM without authentication; only the CRM's
 * administrators reach it, through the routes in ./routes.ts.
 */

/** How long each call may take, in milliseconds. A check asks the registry (up to 30 s). */
export const UPDATER_TIMEOUTS = {
  status: 3_000,
  check: 35_000,
  install: 10_000,
  channel: 35_000,
} as const;

export type UpdaterCall =
  | { call: "status" }
  | { call: "check" }
  | { call: "install"; version: string }
  | { call: "channel"; channel: "stable" | "preview" };

export type UpdaterResult =
  /** The updater answered with its status (200, or 202 for an install). */
  | { kind: "ok"; status: UpdaterStatus }
  /** The updater answered with an error (4xx/5xx, its HTTP status in `code`) or with something that is not a status. */
  | { kind: "refused"; error: string; code: number }
  /** No updater: UPDATER_URL is empty, nothing answers there, or it did not answer in time. */
  | { kind: "unreachable"; error: string };

const REQUESTS = {
  status: { method: "GET", path: "/v1/status" },
  check: { method: "POST", path: "/v1/check" },
  install: { method: "POST", path: "/v1/install" },
  channel: { method: "POST", path: "/v1/channel" },
} as const;

const MAX_ERROR = 500;

function errorOf(body: unknown, status: number): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string" && error.trim() !== "") return error.trim().slice(0, MAX_ERROR);
  return `The update service refused the request (HTTP ${status}).`;
}

/** Calls the updater. Never throws: every outcome is an `UpdaterResult`. */
export async function callUpdater(request: UpdaterCall): Promise<UpdaterResult> {
  const base = config().UPDATER_URL;
  if (!base) return { kind: "unreachable", error: "Updates are switched off (UPDATER_URL is empty)." };
  const { method, path } = REQUESTS[request.call];
  const body =
    request.call === "install"
      ? { version: request.version }
      : request.call === "channel"
        ? { channel: request.channel }
        : undefined;
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers:
        body === undefined
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(UPDATER_TIMEOUTS[request.call]),
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === "TimeoutError";
    // Administrators' pages ask for the status every few minutes: keep that quiet.
    logger[request.call === "status" ? "debug" : "warn"](
      { err: error, call: request.call },
      "update service not reachable",
    );
    return {
      kind: "unreachable",
      error: timedOut ? "The update service did not answer in time." : "The update service is not reachable.",
    };
  }
  let data: unknown = null;
  try {
    const text = await response.text();
    if (text) data = JSON.parse(text);
  } catch {
    // Not JSON: an error answer gets a generic message; a 2xx is not a status.
  }
  if (!response.ok) {
    logger.info({ call: request.call, status: response.status }, "update service refused");
    return { kind: "refused", error: errorOf(data, response.status), code: response.status };
  }
  const parsed = updaterStatusSchema.safeParse(data);
  if (!parsed.success) {
    logger.warn(
      { call: request.call, issues: parsed.error.issues.length },
      "unexpected update service answer",
    );
    return {
      kind: "refused",
      error: "The update service sent an answer the CRM does not understand.",
      code: response.status,
    };
  }
  return { kind: "ok", status: parsed.data };
}
