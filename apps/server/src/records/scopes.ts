import type { ShareableType } from "@crm/shared/entities";
import type { ApiScope } from "@crm/shared/roles";
import { forbidden } from "../http/errors";
import type { ServiceContext } from "../core/context";

/** The API key scopes that read and change each shareable type. */
export const TYPE_SCOPES: Record<ShareableType, { read: ApiScope; write: ApiScope }> = {
  contact: { read: "contacts:read", write: "contacts:write" },
  organization: { read: "organizations:read", write: "organizations:write" },
  deal: { read: "deals:read", write: "deals:write" },
  event: { read: "events:read", write: "events:write" },
  meeting: { read: "meetings:read", write: "meetings:write" },
  segment: { read: "segments:read", write: "segments:write" },
  form: { read: "forms:read", write: "forms:write" },
  email_template: { read: "mailings:read", write: "mailings:write" },
  mailing: { read: "mailings:read", write: "mailings:write" },
};

/** Whether the principal holds the scope (people hold every scope). */
export function hasScope(ctx: ServiceContext, scope: ApiScope): boolean {
  return ctx.principal.kind !== "api_key" || ctx.principal.scopes.includes(scope);
}

/** Throws 403 unless an API key holds one of the scopes. */
export function requireAnyScope(ctx: ServiceContext, scopes: ApiScope[]) {
  if (!scopes.some((scope) => hasScope(ctx, scope))) {
    throw forbidden(`This API key lacks the ${scopes.join(" or ")} scope`);
  }
}
