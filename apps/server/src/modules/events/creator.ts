import { eq } from "drizzle-orm";
import { API_SCOPES, type ApiScope } from "@crm/shared/roles";
import type { Db } from "../../db/client";
import { apiKeys } from "../../db/schema";
import type { Principal } from "../../auth/principal";
import { loadUserPrincipal } from "../../auth/resolve";
import { apiKeyStatus } from "../../auth/api-keys";
import type { ServiceContext } from "../../core/context";

/**
 * Background work (email schedules, invitations) runs with the access of
 * whoever started it: the person, or the API key. The columns to store and
 * the principal to load later.
 */

export type CreatorColumns = { createdBy: string | null; createdByApiKeyId: string | null };

export function creatorColumns(ctx: ServiceContext): CreatorColumns {
  return {
    createdBy: ctx.principal.kind === "user" ? ctx.principal.id : null,
    createdByApiKeyId: ctx.principal.kind === "api_key" ? ctx.principal.id : null,
  };
}

/**
 * The creator's current principal, or null with the reason why the work
 * can't run (a deactivated person, a revoked key).
 */
export async function loadCreator(
  db: Db,
  creator: CreatorColumns,
): Promise<{ principal: Principal } | { principal: null; reason: string }> {
  if (creator.createdBy) {
    const principal = await loadUserPrincipal(db, creator.createdBy);
    return principal
      ? { principal }
      : { principal: null, reason: "The person who set this up was deactivated or removed" };
  }
  if (creator.createdByApiKeyId) {
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.id, creator.createdByApiKeyId));
    if (!key || apiKeyStatus(key) !== "active") {
      return { principal: null, reason: "The API key that set this up was revoked or has expired" };
    }
    const known = new Set<string>(API_SCOPES);
    return {
      principal: {
        kind: "api_key",
        id: key.id,
        role: key.role,
        name: key.name,
        scopes: key.scopes.filter((scope): scope is ApiScope => known.has(scope)),
      },
    };
  }
  return { principal: null, reason: "The person who set this up was removed" };
}

/** A service context for background work on behalf of `principal`. */
export function backgroundContext(db: Db, principal: Principal): ServiceContext {
  return { db, principal, request: { ip: null, userAgent: null, requestId: "worker" } };
}
