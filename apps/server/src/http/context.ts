import type { Context } from "hono";
import { getDb } from "../db/client";
import type { ServiceContext } from "../core/context";
import type { AppEnv } from "./env";
import { forbidden, unauthorized } from "./errors";
import { clientIp } from "./client-ip";

/**
 * The service context of an authenticated request; throws 401 for anonymous
 * requests. Every protected route handler starts with `const context = ctx(c)`.
 */
export function ctx(
  c: Context<AppEnv>,
  { allowPendingEnrollment = false }: { allowPendingEnrollment?: boolean } = {},
): ServiceContext {
  const principal = c.get("principal");
  if (!principal) throw unauthorized();
  if (!allowPendingEnrollment && c.get("twoFactorEnrollmentRequired")) {
    throw forbidden("Set up two-factor authentication to continue");
  }
  return {
    db: c.get("requestTransaction") ?? getDb(),
    principal,
    request: {
      ip: clientIp(c),
      userAgent: c.req.header("user-agent") ?? null,
      requestId: c.get("requestId"),
    },
  };
}
