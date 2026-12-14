import { roleAtLeast, type ApiScope, type Role } from "@crm/shared/roles";
import type { Db } from "../db/client";
import { isOperator, type OperatorPrincipal, type Principal, type UserPrincipal } from "../auth/principal";
import { forbidden } from "../http/errors";

export type RequestInfo = { ip: string | null; userAgent: string | null; requestId: string };

/**
 * Everything a service needs: the database, who is acting, and request
 * metadata for the audit log. Routes build it with `ctx(c)`; jobs build it
 * with `systemContext()`.
 */
export type ServiceContext = { db: Db; principal: Principal; request?: RequestInfo };

/** The context of the settings pages: a request's, or the operator command's (`cli settings`, `cli tokens`). */
export type AdminContext = Omit<ServiceContext, "principal"> & { principal: Principal | OperatorPrincipal };

/** Throws 403 unless the principal has at least `role`. */
export function requireRole(ctx: ServiceContext, role: Role) {
  if (!roleAtLeast(ctx.principal.role, role)) throw forbidden();
}

/** Whether the principal may perform `scope`. People have every scope; API keys only granted ones. */
export function hasScope(ctx: ServiceContext, scope: ApiScope): boolean {
  return ctx.principal.kind !== "api_key" || ctx.principal.scopes.includes(scope);
}

/** Throws 403 unless the principal may perform `scope`. */
export function requireScope(ctx: ServiceContext, scope: ApiScope) {
  if (!hasScope(ctx, scope)) throw forbidden(`This API key lacks the ${scope} scope`);
}

/** For account and administration endpoints that API keys must never use. */
export function requireUser(ctx: ServiceContext): UserPrincipal {
  if (ctx.principal.kind !== "user") throw forbidden("Only signed-in people can do this");
  return ctx.principal;
}

/** Signed-in administrator (never an API key). */
export function requireAdmin(ctx: ServiceContext): UserPrincipal {
  const user = requireUser(ctx);
  if (!roleAtLeast(user.role, "admin")) throw forbidden();
  return user;
}

/** Signed-in administrator (never an API key), or the operator command on the server. */
export function requireAdminOrOperator({
  principal,
  ...ctx
}: AdminContext): UserPrincipal | OperatorPrincipal {
  return isOperator(principal) ? principal : requireAdmin({ ...ctx, principal });
}

/** Integration credentials, updates and audit data are reserved for superadmins. */
export function requireSuperadmin(ctx: ServiceContext): UserPrincipal {
  const user = requireUser(ctx);
  if (user.role !== "superadmin") throw forbidden();
  return user;
}

export function requireSuperadminOrOperator({
  principal,
  ...ctx
}: AdminContext): UserPrincipal | OperatorPrincipal {
  return isOperator(principal) ? principal : requireSuperadmin({ ...ctx, principal });
}
