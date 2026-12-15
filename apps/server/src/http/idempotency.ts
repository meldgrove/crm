import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { apiIdempotency } from "../db/schema";
import type { AppEnv } from "./env";
import { AppError, badRequest } from "./errors";

/** Stored responses are replayed for this long (cleanup: jobs/maintenance.ts). */
export const IDEMPOTENCY_TTL_HOURS = 24;
/** A first request still unanswered after this long is treated as abandoned (crashed process). */
export const IDEMPOTENCY_ABANDONED_MINUTES = 5;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 200;

const UNSAFE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
// Preserve downloads, never request-specific headers such as cookies or request IDs.
const REPLAY_HEADERS = ["content-type", "content-disposition", "cache-control"];
const VALID_KEY = /^[\x20-\x7e]+$/;

/**
 * Responses that are not stored: the request changed nothing and may be sent
 * again with the same key (malformed or invalid input, rate limits, server
 * errors).
 */
function releasesKey(status: number): boolean {
  return status === 400 || status === 422 || status === 429 || status >= 500;
}

function idempotencyConflict(message: string): AppError {
  return new AppError(409, "conflict", message);
}

/**
 * `Idempotency-Key` for API-key requests that change data (POST, PATCH, PUT,
 * DELETE). The first request with a key runs; its status and body are stored
 * with a hash of method, path (with query) and body. A repeat of the same
 * request returns the stored response with `Idempotent-Replayed: true`. The
 * same key with a different request, or while the first is still running,
 * answers 409. Keys belong to one API key and last 24 hours.
 */
export const idempotency: MiddlewareHandler<AppEnv> = async (c, next) => {
  const principal = c.get("principal");
  const header = c.req.header("idempotency-key");
  if (header === undefined || principal?.kind !== "api_key" || !UNSAFE_METHODS.has(c.req.method)) {
    return next();
  }
  const key = header.trim();
  if (!key || key.length > IDEMPOTENCY_KEY_MAX_LENGTH || !VALID_KEY.test(key)) {
    throw badRequest(`Idempotency-Key must be 1 to ${IDEMPOTENCY_KEY_MAX_LENGTH} printable ASCII characters`);
  }

  const url = new URL(c.req.url);
  const path = `${url.pathname}${url.search}`;
  // Read as bytes: the cached body stays available to the route (JSON or uploads).
  const body = Buffer.from(await c.req.arrayBuffer());
  const requestHash = createHash("sha256").update(`${c.req.method}\n${path}\n`).update(body).digest("hex");

  return getDb().transaction(async (db) => {
    // An uncommitted claim is invisible. Avoid waiting on its unique constraint
    // and give concurrent callers the usual immediate retry response.
    const { rows } = await db.execute<{ acquired: boolean }>(sql`
      select pg_try_advisory_xact_lock(hashtextextended(${`retry:${principal.id}:${key}`}, 0)) as acquired`);
    if (!rows[0]?.acquired) {
      c.header("Retry-After", "1");
      throw idempotencyConflict("A request with this Idempotency-Key is still in progress");
    }
    const [claimed] = await db
      .insert(apiIdempotency)
      .values({ apiKeyId: principal.id, key, method: c.req.method, path, requestHash })
      .onConflictDoUpdate({
        target: [apiIdempotency.apiKeyId, apiIdempotency.key],
        set: {
          method: c.req.method,
          path,
          requestHash,
          responseStatus: null,
          responseBody: null,
          responseHeaders: null,
          createdAt: sql`now()`,
        },
        // Older versions could leave an unfinished claim behind after a crash.
        setWhere: sql`${apiIdempotency.createdAt} < now() - make_interval(hours => ${IDEMPOTENCY_TTL_HOURS})
        or (${apiIdempotency.responseStatus} is null
            and ${apiIdempotency.createdAt} < now() - make_interval(mins => ${IDEMPOTENCY_ABANDONED_MINUTES}))`,
      })
      .returning({ key: apiIdempotency.key });

    const where = and(eq(apiIdempotency.apiKeyId, principal.id), eq(apiIdempotency.key, key));
    if (!claimed) {
      const [stored] = await db.select().from(apiIdempotency).where(where);
      if (!stored) throw idempotencyConflict("This Idempotency-Key is in use. Try again.");
      if (stored.requestHash !== requestHash) {
        throw idempotencyConflict("This Idempotency-Key was already used for a different request");
      }
      if (stored.responseStatus === null) {
        c.header("Retry-After", "1");
        throw idempotencyConflict("A request with this Idempotency-Key is still in progress");
      }
      const headers = { ...stored.responseHeaders, "idempotent-replayed": "true" };
      if (stored.responseBody === null || stored.responseBody === "") {
        return c.body(null, stored.responseStatus as StatusCode, headers);
      }
      return c.body(stored.responseBody, stored.responseStatus as ContentfulStatusCode, {
        "content-type": "application/json",
        ...headers,
      });
    }

    // Hono converts thrown errors into responses before next() returns. Undo
    // the handler's writes even if we keep the error response (e.g. a 409).
    const failed = new Error("Roll back failed request");
    try {
      await db.transaction(async (tx) => {
        c.set("requestTransaction", tx);
        await next();
        if (c.res.status >= 400) throw failed;
      });
    } catch (error) {
      if (error !== failed) throw error;
    }
    const status = c.res.status;
    if (releasesKey(status)) {
      await db.delete(apiIdempotency).where(where);
    } else {
      const responseBody = Buffer.from(await c.res.clone().arrayBuffer()).toString("utf8");
      const responseHeaders: Record<string, string> = {};
      for (const name of REPLAY_HEADERS) {
        const value = c.res.headers.get(name);
        if (value !== null) responseHeaders[name] = value;
      }
      const saved = await db
        .update(apiIdempotency)
        .set({ responseStatus: status, responseBody, responseHeaders })
        .where(where);
      if (saved.rowCount !== 1) throw new Error("Could not save API response");
    }
  });
};
