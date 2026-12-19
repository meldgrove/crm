import { moduleEnabled } from "../core/modules";
import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { config } from "../config";
import { getDb } from "../db/client";
import { bearerToken, resolvePrincipal } from "../auth/resolve";
import { logger } from "../logger";
import type { AppEnv } from "./env";
import { freshSeconds, nativeSessionSeconds } from "../auth/native";
import { AppError, unauthorized, notFound } from "./errors";

export const requestId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const incoming = c.req.header("x-request-id");
  const id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  c.set("requestId", id);
  c.header("x-request-id", id);
  await next();
};

export const requestLog: MiddlewareHandler<AppEnv> = async (c, next) => {
  const started = performance.now();
  await next();
  const path = c.req.path;
  if (path.startsWith("/-/") || path.startsWith("/assets/")) return;
  logger.info(
    {
      requestId: c.get("requestId"),
      method: c.req.method,
      // Route parameters can contain credentials, such as an invitation token.
      route: routePath(c),
      status: c.res.status,
      ms: Math.round(performance.now() - started),
      principal: c.get("principal")?.kind ?? null,
    },
    "request",
  );
};

// Limit the challenge to security-sensitive actions. Business records and
// administrative reads remain usable throughout the ordinary session.
const sensitiveWrites = new Set([
  "users",
  "teams",
  "sharing",
  "api-keys",
  "webhooks",
  "settings",
  "modules",
  "email-accounts",
  "system-email",
  "switcher",
  "hubspot",
  "exports",
]);

function requiresFreshLogin(path: string) {
  const [, api, version, area, action, part, operation] = path.split("/");
  if (api !== "api" || version !== "v1" || !area) return false;
  return (
    sensitiveWrites.has(area) ||
    (area === "updates" && (action === "install" || action === "channel")) ||
    (area === "attendance" && action === "settings") ||
    (area === "me" && action === "hub" && part === "consent") ||
    (area === "metadata" && part === "field-permissions") ||
    (area === "contacts" && part === "privacy" && (operation === "erase" || operation === "export"))
  );
}

/** Block disabled APIs before even an idempotency replay. Links that
 * unsubscribe from a past mailing remain outside the staff API. */
export const checkModule: MiddlewareHandler<AppEnv> = async (c, next) => {
  const path = c.req.path.slice("/api/v1".length);
  if (
    /^\/(?:deals|pipelines|stages|(?:sharing|metadata|imports|follow-ups|views\/default)\/deal)(?:\/|$)/.test(
      path,
    )
  ) {
    if (!(await moduleEnabled("deals"))) throw notFound();
  } else if (/^\/(?:mailings|sharing\/mailing)(?:\/|$)/.test(path)) {
    if (!(await moduleEnabled("mailings"))) throw notFound();
  }
  await next();
};

/** Resolves the principal (API key or session) for every API request. */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const resolved = await resolvePrincipal(getDb(), c.req.raw.headers);
  if (
    config().IAM_NATIVE &&
    resolved?.via === "session" &&
    !SAFE_METHODS.has(c.req.method) &&
    requiresFreshLogin(c.req.path)
  ) {
    // Native expiry is fixed to auth_time + 12h, never the ID token issue time.
    const signedInAt = resolved.expiresAt.getTime() - nativeSessionSeconds * 1000;
    if (signedInAt + freshSeconds * 1000 <= Date.now()) {
      throw new AppError(403, "reauth_required", "Verify your identity with IAM and try again.");
    }
  }
  c.set("principal", resolved?.principal ?? null);
  c.set("authVia", resolved?.via ?? null);
  c.set("twoFactorEnrollmentRequired", resolved?.via === "session" && resolved.twoFactorEnrollmentRequired);
  await next();
};

const signedInBody = bodyLimit({ maxSize: 12 * 1024 * 1024 });
/** Signing in, setup, invitations and the Zoom webhook: the only bodies anyone may send. */
const anonymousBody = bodyLimit({
  maxSize: 64 * 1024,
  onError: () => {
    throw unauthorized();
  },
});
/** These check the secret of an email account first, and limit the body themselves. */
const SECRET_PATHS = /^\/api\/v1\/(?:inbound-email|email-events)\//;

/**
 * Limits the body of an API request, after `authenticate`: a body that doesn't
 * declare its size is read into memory to count it, and JSON is parsed before
 * a route asks who is there. Strangers could fill the memory with that.
 */
export const requestSize: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("principal")) return signedInBody(c, next);
  if (SECRET_PATHS.test(c.req.path)) return next();
  return anonymousBody(c, next);
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Cross-site request protection for cookie-authenticated requests: unsafe
 * methods need an Origin of the application itself. Bearer-token requests
 * carry no ambient credentials and are exempt.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method) || !c.req.header("cookie") || bearerToken(c.req.raw.headers)) {
    return next();
  }
  const origin = c.req.header("origin");
  const allowed = new Set([new URL(config().APP_URL).origin, new URL(config().publicUrl).origin]);
  if (origin ? !allowed.has(origin) : c.req.header("sec-fetch-site") !== "same-origin") {
    throw new AppError(403, "forbidden", "Cross-site request rejected");
  }
  await next();
};
