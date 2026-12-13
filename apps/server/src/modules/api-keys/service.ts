import { asc, desc, eq, sql } from "drizzle-orm";
import { API_SCOPES, type ApiScope } from "@crm/shared/roles";
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  isWriteScope,
  type ApiKey,
  type ApiKeyList,
  type CreateApiKey,
  type CreatedApiKey,
  type UpdateApiKey,
} from "@crm/shared/api/api-keys";
import { apiKeys, users } from "../../db/schema";
import { requireSuperadminOrOperator, type AdminContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { fieldError, notFound } from "../../http/errors";
import { apiKeyStatus, generateApiKey } from "../../auth/api-keys";

const known = new Set<string>(API_SCOPES);

async function loadKeys(ctx: AdminContext, id?: string): Promise<ApiKey[]> {
  const rows = await ctx.db
    .select({
      key: apiKeys,
      creator: { id: users.id, name: users.name, isActive: users.isActive },
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.createdBy))
    .where(id ? eq(apiKeys.id, id) : undefined)
    // Working keys first, then newest first.
    .orderBy(asc(sql`${apiKeys.revokedAt} is not null`), desc(apiKeys.createdAt));
  const now = Date.now();
  return rows.map(({ key, creator }) => ({
    id: key.id,
    name: key.name,
    description: key.description,
    prefix: key.prefix,
    role: key.role,
    scopes: key.scopes.filter((scope): scope is ApiScope => known.has(scope)),
    status: apiKeyStatus(key, now),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
    createdBy: creator?.id ? { id: creator.id, name: creator.name, isActive: creator.isActive } : null,
  }));
}

async function loadKey(ctx: AdminContext, id: string): Promise<ApiKey> {
  const [key] = await loadKeys(ctx, id);
  if (!key) throw notFound("API key not found");
  return key;
}

export async function listApiKeys(ctx: AdminContext): Promise<ApiKeyList> {
  requireSuperadminOrOperator(ctx);
  return { items: await loadKeys(ctx) };
}

/** Creates a key and returns its token, the only time the token is available. */
export async function createApiKey(ctx: AdminContext, input: CreateApiKey): Promise<CreatedApiKey> {
  const admin = requireSuperadminOrOperator(ctx);
  const scopes = API_SCOPES.filter((scope) => input.scopes.includes(scope));
  if (input.role === "viewer" && scopes.some(isWriteScope)) {
    throw fieldError("scopes", "Viewer keys can only have read scopes");
  }
  let expiresAt: Date | null;
  if (input.expiresAt === null) {
    expiresAt = null;
  } else if (input.expiresAt === undefined) {
    expiresAt = new Date(Date.now() + API_KEY_DEFAULT_EXPIRY_DAYS * 86_400_000);
  } else {
    expiresAt = new Date(input.expiresAt);
    if (expiresAt.getTime() <= Date.now()) throw fieldError("expiresAt", "Choose a date in the future");
  }
  const key = generateApiKey();
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(apiKeys)
      .values({
        name: input.name,
        description: input.description || null,
        keyHash: key.hash,
        prefix: key.prefix,
        role: input.role,
        scopes,
        expiresAt,
        createdBy: admin.id,
      })
      .returning({ id: apiKeys.id });
    await audit(tx, ctx, {
      category: "security",
      action: "api_key.created",
      entityType: "api_key",
      entityId: row!.id,
      changes: {
        name: input.name,
        prefix: key.prefix,
        role: input.role,
        scopes,
        expiresAt: expiresAt?.toISOString() ?? null,
      },
    });
    return row!.id;
  });
  return { apiKey: await loadKey(ctx, id), token: key.token };
}

export async function updateApiKey(ctx: AdminContext, id: string, input: UpdateApiKey): Promise<ApiKey> {
  requireSuperadminOrOperator(ctx);
  const [before] = await ctx.db.select().from(apiKeys).where(eq(apiKeys.id, id));
  if (!before) throw notFound("API key not found");
  const next: { name?: string; description?: string | null } = {};
  if (input.name !== undefined) next.name = input.name;
  if (input.description !== undefined) next.description = input.description || null;
  const changes = diff(before, next);
  if (Object.keys(changes).length > 0) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(apiKeys).set(next).where(eq(apiKeys.id, id));
      await audit(tx, ctx, {
        category: "security",
        action: "api_key.updated",
        entityType: "api_key",
        entityId: id,
        changes,
      });
    });
  }
  return loadKey(ctx, id);
}

/** Revokes a key at once. Revoking a revoked key changes nothing. */
export async function revokeApiKey(ctx: AdminContext, id: string): Promise<ApiKey> {
  requireSuperadminOrOperator(ctx);
  const [before] = await ctx.db.select().from(apiKeys).where(eq(apiKeys.id, id));
  if (!before) throw notFound("API key not found");
  if (!before.revokedAt) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
      await audit(tx, ctx, {
        category: "security",
        action: "api_key.revoked",
        entityType: "api_key",
        entityId: id,
        changes: { name: before.name, prefix: before.prefix },
      });
    });
  }
  return loadKey(ctx, id);
}
