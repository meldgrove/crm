import { z } from "zod";

/** What the sign-in page needs to know. Public. */
export const authConfigSchema = z
  .object({
    appName: z.string(),
    organizationName: z.string(),
    /** True until the first administrator exists. */
    needsSetup: z.boolean(),
    passwordLogin: z.boolean(),
    sso: z.object({ enabled: z.boolean(), name: z.string() }),
    /** The setup asks for SETUP_TOKEN from the server's configuration. */
    setupTokenRequired: z.boolean(),
  })
  .meta({ id: "AuthConfig" });
export type AuthConfig = z.infer<typeof authConfigSchema>;

export const setupSchema = z.object({
  organizationName: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  email: z.email().max(320),
  password: z.string().min(10).max(256),
  /** Required when the server sets SETUP_TOKEN. */
  setupToken: z.string().max(500).optional(),
});
export type SetupInput = z.infer<typeof setupSchema>;
