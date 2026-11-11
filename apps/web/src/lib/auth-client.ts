import { createAuthClient } from "better-auth/react";
import { twoFactorClient } from "better-auth/client/plugins";
import { passkeyClient } from "@better-auth/passkey/client";

/**
 * Sign-in, sign-out, passwords, two-factor and passkeys (server: /api/auth).
 * Single sign-on: `authClient.signIn.social({ provider: "oidc" })`.
 */
export const authClient = createAuthClient({
  basePath: "/api/auth",
  plugins: [
    twoFactorClient({
      onTwoFactorRedirect: () => {
        window.location.assign(`/login/two-factor${window.location.search}`);
      },
    }),
    passkeyClient(),
  ],
});
