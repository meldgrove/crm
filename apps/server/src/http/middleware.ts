import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { config } from "../config";
import { getDb } from "../db/client";
import { bearerToken, resolvePrincipal } from "../auth/resolve";
import { logger } from "../logger";
import type { AppEnv } from "./env";
import { AppError } from "./errors";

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

/** Resolves the principal (API key or session) for every API request. */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const resolved = await resolvePrincipal(getDb(), c.req.raw.headers);
  c.set("principal", resolved?.principal ?? null);
  c.set("authVia", resolved?.via ?? null);
  c.set("twoFactorEnrollmentRequired", resolved?.via === "session" && resolved.twoFactorEnrollmentRequired);
  await next();
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Cross-site request protection for cookie-authenticated requests: unsafe
 * methods need an Origin of the application itself. Bearer-token requests
 * carry no ambient credentials and are exempt.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method) || !c.req.header("cookie") || bearerToken(c.req.raw.headers) !== null) {
    return next();
  }
  const origin = c.req.header("origin");
  const allowed = new Set([new URL(config().APP_URL).origin, new URL(config().publicUrl).origin]);
  if (origin ? !allowed.has(origin) : c.req.header("sec-fetch-site") !== "same-origin") {
    throw new AppError(403, "forbidden", "Cross-site request rejected");
  }
  await next();
};
