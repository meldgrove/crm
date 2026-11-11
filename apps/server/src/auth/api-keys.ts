import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { API_SCOPES, type ApiScope } from "@crm/shared/roles";
import type { ApiKeyStatus } from "@crm/shared/api/api-keys";
import type { DbOrTx } from "../db/client";
import { getDb } from "../db/client";
import { apiKeys } from "../db/schema";
import { randomToken, sha256 } from "../core/crypto";
import { config } from "../config";
import { consumeRateLimit } from "../http/rate-limit";
import { tooManyRequests } from "../http/errors";
import type { AppEnv } from "../http/env";
import type { ApiKeyPrincipal } from "./principal";

export const API_KEY_PREFIX = "crm_";

/** A new API key. The token is shown once; only its hash is stored. */
export function generateApiKey(): { token: string; hash: string; prefix: string } {
  const token = `${API_KEY_PREFIX}${randomToken(32)}`;
  return { token, hash: sha256(token), prefix: token.slice(0, API_KEY_PREFIX.length + 6) };
}

/** Whether a key works: revoked wins over expired. */
export function apiKeyStatus(
  key: { revokedAt: Date | null; expiresAt: Date | null },
  now = Date.now(),
): ApiKeyStatus {
  if (key.revokedAt) return "revoked";
  if (key.expiresAt && key.expiresAt.getTime() <= now) return "expired";
  return "active";
}

const LAST_USED_RESOLUTION_MS = 60_000;

/**
 * The principal of a bearer token, or null when it is unknown, revoked or
 * expired. Keys do not depend on the person who created them: deactivating
 * that person leaves their keys working (the key list flags them).
 */
export async function principalForApiKey(db: DbOrTx, token: string): Promise<ApiKeyPrincipal | null> {
  if (!token.startsWith(API_KEY_PREFIX) || token.length > 200) return null;
  const [key] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, sha256(token)));
  if (!key || apiKeyStatus(key) !== "active") return null;
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, key.id));
  }
  const known = new Set<string>(API_SCOPES);
  return {
    kind: "api_key",
    id: key.id,
    role: key.role,
    name: key.name,
    scopes: key.scopes.filter((scope): scope is ApiScope => known.has(scope)),
  };
}

/**
 * At most API_RATE_LIMIT_PER_MINUTE requests per API key and minute (fixed
 * window, shared by every process). Session requests are not counted here.
 */
export const apiKeyRateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const principal = c.get("principal");
  const limit = config().API_RATE_LIMIT_PER_MINUTE;
  if (principal?.kind !== "api_key" || limit === 0) return next();
  const result = await consumeRateLimit(getDb(), `api-key:${principal.id}`, limit, 60);
  if (!result.allowed) {
    c.header("Retry-After", String(result.retryAfterSeconds));
    throw tooManyRequests("Too many requests for this API key. Try again later.");
  }
  await next();
};
