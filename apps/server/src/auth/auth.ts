import { CLIENT_IP_HEADER } from "../http/client-ip";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth, twoFactor } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import { eq } from "drizzle-orm";
import { config } from "../config";
import { getDb } from "../db/client";
import { accounts, authRateLimits, passkeys, sessions, twoFactors, users, verifications } from "../db/schema";
import { queueMessage } from "../email/outbox";
import { renderSystemMail } from "../email/system-mail";
import { getSettings } from "../core/settings";
import {
  PASSWORD_SIGN_IN_PATHS,
  recordBlockedSignIn,
  recordSecurityEvent,
  recordSignIn,
  requestMeta,
  securityEvents,
  signInMethod,
} from "./security-events";
import { errorForLog, logger } from "../logger";

function createAuth() {
  const settings = config();
  const appUrl = new URL(settings.APP_URL);
  return betterAuth({
    appName: settings.APP_NAME,
    baseURL: settings.APP_URL,
    basePath: "/api/auth",
    secret: settings.AUTH_SECRET,
    trustedOrigins: [settings.APP_URL],
    // Let Hono handle unexpected auth errors instead of the SDK's raw stderr fallback.
    onAPIError: { throw: true },
    logger: {
      log(level, message: unknown, ...args: unknown[]) {
        // SDK messages and arguments can contain verification tokens or SQL parameters.
        const error = [message, ...args].find((value) => value instanceof Error);
        logger[level]({ err: error ? errorForLog(error) : undefined }, "authentication library");
      },
    },
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        twoFactor: twoFactors,
        passkey: passkeys,
        rateLimit: authRateLimits,
      },
    }),
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: "crm",
      useSecureCookies: appUrl.protocol === "https:",
      // The app passes the client address it determined (src/http/client-ip.ts)
      // in this header, so rate limits and sessions see the real client.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    emailAndPassword: {
      enabled: !settings.DISABLE_PASSWORD_LOGIN,
      // Accounts come from invitations (src/modules/users) or the first-run setup.
      disableSignUp: true,
      minPasswordLength: 10,
      maxPasswordLength: 256,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      onPasswordReset: async ({ user }, request) => {
        const meta = requestMeta(request?.headers);
        await recordSecurityEvent(getDb(), {
          action: "user.password_reset",
          userId: user.id,
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
        }).catch((error: unknown) => logger.error({ err: error }, "could not write security event"));
      },
      sendResetPassword: async ({ user, url }) => {
        const db = getDb();
        const org = await getSettings(db);
        const mail = renderSystemMail({
          heading: "Reset your password",
          paragraphs: [
            `Hello ${user.name},`,
            "Someone asked to reset the password of your account. If it was you, choose a new password:",
          ],
          action: { label: "Choose a new password", url },
          footer: "The link expires in one hour. If you didn't ask for this, ignore this email.",
          organizationName: org.organizationName,
          brandColor: org.brandColor,
        });
        await queueMessage(db, {
          kind: "password_reset",
          to: { email: user.email, name: user.name },
          subject: "Reset your password",
          ...mail,
        });
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      // Short cache: deactivation and revocation take effect within a minute.
      cookieCache: { enabled: true, maxAge: 60 },
    },
    account: {
      accountLinking: { enabled: true, trustedProviders: ["oidc"], allowDifferentEmails: false },
    },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100 },
    plugins: [
      // Passwordless: people who only use single sign-on can still set up two-factor.
      // Whoever has a password must still confirm it.
      twoFactor({ issuer: settings.APP_NAME, allowPasswordless: true }),
      passkey({ rpID: appUrl.hostname, rpName: settings.APP_NAME, origin: settings.APP_URL }),
      ...(settings.oidcEnabled
        ? [
            genericOAuth({
              config: [
                {
                  providerId: "oidc",
                  discoveryUrl: `${settings.OIDC_ISSUER!.replace(/\/+$/, "")}/.well-known/openid-configuration`,
                  clientId: settings.OIDC_CLIENT_ID!,
                  clientSecret: settings.OIDC_CLIENT_SECRET!,
                  scopes: settings.OIDC_SCOPES.split(/\s+/).filter(Boolean),
                  pkce: true,
                  // disableImplicitSignUp alone still lets a sign-in that asks for sign-up create an account.
                  disableImplicitSignUp: !settings.OIDC_AUTO_CREATE_USERS,
                  disableSignUp: !settings.OIDC_AUTO_CREATE_USERS,
                },
              ],
            }),
          ]
        : []),
      securityEvents(),
    ],
    databaseHooks: {
      user: {
        update: {
          after: async (user, context) => {
            // Confirming the first code turns two-factor on (the library updates the user then).
            if (context?.path === "/two-factor/verify-totp" && user.twoFactorEnabled) {
              const meta = requestMeta(context.headers);
              await recordSecurityEvent(getDb(), {
                action: "user.two_factor_enabled",
                userId: user.id,
                ipAddress: meta.ip,
                userAgent: meta.userAgent,
              }).catch((error: unknown) => logger.error({ err: error }, "could not write security event"));
            }
          },
        },
      },
      session: {
        create: {
          // Deactivated people cannot start a session, whatever the login method.
          before: async (session, context) => {
            const [user] = await getDb()
              .select({ isActive: users.isActive })
              .from(users)
              .where(eq(users.id, session.userId));
            if (!user?.isActive) {
              // Password sign-ins are recorded by the security-events plugin.
              if (user && !PASSWORD_SIGN_IN_PATHS.has(context?.path ?? "")) {
                await recordBlockedSignIn(session.userId, signInMethod(context?.path), context?.headers);
              }
              return false;
            }
            return { data: session };
          },
          after: async (session, context) => {
            // Password sign-ins are recorded after the two-factor decision (security-events plugin).
            if (PASSWORD_SIGN_IN_PATHS.has(context?.path ?? "")) return;
            // A session replaced for someone already signed in (enabling two-factor,
            // changing the password) is not a sign-in.
            if (context?.context.session) return;
            await recordSignIn(session.userId, signInMethod(context?.path), {
              ipAddress: session.ipAddress,
              userAgent: session.userAgent,
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
let instance: Auth | undefined;

/** The authentication library instance (created on first use, after configuration loads). */
export function auth(): Auth {
  instance ??= createAuth();
  return instance;
}
