import type { MiddlewareHandler } from "hono";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { getDb } from "../db/client";
import { rateLimitBuckets } from "../db/schema";
import type { AppEnv } from "./env";
import { clientAddressKey } from "../core/crypto";
import { clientIp } from "./client-ip";
import { tooManyRequests } from "./errors";

/**
 * Counts one request against a fixed window, in PostgreSQL so every process
 * shares the count. Returns whether the request is allowed.
 */
export async function consumeRateLimit(
  db: DbOrTx,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const result = await db.execute<{ count: number; reset_at: Date }>(sql`
    insert into ${rateLimitBuckets} (key, count, reset_at)
    values (${key}, 1, now() + make_interval(secs => ${windowSeconds}))
    on conflict (key) do update set
      count = case when ${rateLimitBuckets.resetAt} <= now() then 1 else ${rateLimitBuckets.count} + 1 end,
      reset_at = case when ${rateLimitBuckets.resetAt} <= now() then now() + make_interval(secs => ${windowSeconds}) else ${rateLimitBuckets.resetAt} end
    returning count, reset_at`);
  const row = result.rows[0]!;
  const retryAfterSeconds = Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - Date.now()) / 1000));
  return { allowed: row.count <= limit, retryAfterSeconds };
}

/** Middleware: at most `limit` requests per client IP per window for the routes it guards. */
export function rateLimit(name: string, limit: number, windowSeconds: number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const visitor = clientAddressKey(clientIp(c) ?? "unknown");
    const result = await consumeRateLimit(getDb(), `${name}:${visitor}`, limit, windowSeconds);
    if (!result.allowed) {
      c.header("Retry-After", String(result.retryAfterSeconds));
      throw tooManyRequests();
    }
    await next();
  };
}
