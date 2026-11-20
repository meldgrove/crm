import { roleAtLeast } from "@crm/shared/roles";
import type { Principal } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { forbidden } from "../../http/errors";

/**
 * Who may send mail to many contacts at once: a mailing, or an event email to
 * a segment. Managers and administrators; API keys with the manager role also
 * need `mailings:write` and `contacts:read`.
 */
export function maySendMailings(principal: Principal): boolean {
  return roleAtLeast(principal.role, "manager");
}

/** Throws 403 unless the principal may send mailings (`maySendMailings` and the scopes). */
export function requireMailingSender(ctx: ServiceContext, message = "Only managers can send mailings") {
  if (!maySendMailings(ctx.principal)) throw forbidden(message);
  requireScope(ctx, "mailings:write");
  requireScope(ctx, "contacts:read");
}
