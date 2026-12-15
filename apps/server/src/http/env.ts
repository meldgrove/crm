import type { Principal } from "../auth/principal";
import type { Tx } from "../db/client";

/** Variables every request carries (Hono context). */
export type AppEnv = {
  Variables: {
    requestId: string;
    /** API-key writes with a retry key commit together with their replay response. */
    requestTransaction?: Tx;
    /** Null for anonymous requests. Set by the `authenticate` middleware. */
    principal: Principal | null;
    authVia: "api_key" | "session" | null;
    twoFactorEnrollmentRequired: boolean;
  };
};
