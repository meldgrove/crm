import { z } from "zod";
import { API_SCOPES, ROLES } from "../roles";

/** Roles an API key can have. Administration always needs a signed-in person. */
export const API_KEY_ROLES = ["viewer", "member", "manager"] as const;
export type ApiKeyRole = (typeof API_KEY_ROLES)[number];

export const API_KEY_STATUSES = ["active", "expired", "revoked"] as const;
export type ApiKeyStatus = (typeof API_KEY_STATUSES)[number];

/** Days until a new key expires when the request does not say otherwise. */
export const API_KEY_DEFAULT_EXPIRY_DAYS = 365;

/** True for scopes that allow changes (`<resource>:write`). */
export function isWriteScope(scope: string): boolean {
  return scope.endsWith(":write");
}

/** API scopes grouped by resource, in catalog order: `{ resource, read, write }`. */
export function scopesByResource(): { resource: string; read: string | null; write: string | null }[] {
  const groups = new Map<string, { resource: string; read: string | null; write: string | null }>();
  for (const scope of API_SCOPES) {
    const [resource, access] = scope.split(":") as [string, string];
    const group = groups.get(resource) ?? { resource, read: null, write: null };
    if (access === "read") group.read = scope;
    else group.write = scope;
    groups.set(resource, group);
  }
  return [...groups.values()];
}

export const apiKeySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    /** The first characters of the token, to recognize it. */
    prefix: z.string(),
    role: z.enum(ROLES),
    scopes: z.array(z.enum(API_SCOPES)),
    status: z.enum(API_KEY_STATUSES),
    lastUsedAt: z.iso.datetime().nullable(),
    /** Null: the key never expires. */
    expiresAt: z.iso.datetime().nullable(),
    revokedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    /**
     * Who created the key. Keys are separate principals: they keep working
     * when their creator is deactivated, which `isActive: false` flags.
     */
    createdBy: z.object({ id: z.uuid(), name: z.string(), isActive: z.boolean() }).nullable(),
  })
  .meta({ id: "ApiKey" });
export type ApiKey = z.infer<typeof apiKeySchema>;

export const apiKeyListSchema = z.object({ items: z.array(apiKeySchema) }).meta({ id: "ApiKeyList" });
export type ApiKeyList = z.infer<typeof apiKeyListSchema>;

export const createApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullable().optional(),
    role: z.enum(API_KEY_ROLES),
    scopes: z.array(z.enum(API_SCOPES)).min(1, "Choose at least one scope"),
    /**
     * When the key stops working. Omitted: one year from now. `null`: never
     * (an explicit choice).
     */
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .meta({ id: "CreateApiKey" });
export type CreateApiKey = z.infer<typeof createApiKeySchema>;

export const updateApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
  })
  .meta({ id: "UpdateApiKey" });
export type UpdateApiKey = z.infer<typeof updateApiKeySchema>;

/** The response to creating a key: the only time the token is returned. */
export const createdApiKeySchema = z
  .object({ apiKey: apiKeySchema, token: z.string() })
  .meta({ id: "CreatedApiKey" });
export type CreatedApiKey = z.infer<typeof createdApiKeySchema>;
