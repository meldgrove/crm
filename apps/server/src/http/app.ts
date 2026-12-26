import { switcherHooks } from "../modules/switcher/routes";
import { Hono, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { OpenAPIHono } from "@hono/zod-openapi";
import { ZodError } from "zod";
import type { AppEnv } from "./env";
import { AppError, isRefusedValue } from "./errors";
import { checkModule, authenticate, requestId, requestLog, requestSize, sameOrigin } from "./middleware";
import { idempotency } from "./idempotency";
import { apiKeyRateLimit } from "../auth/api-keys";
import { zodFieldErrors } from "./openapi";
import { webApp } from "./static";
import { getDb } from "../db/client";
import { activePolicy } from "../auth/staff";
import { auth } from "../auth/auth";
import { backchannelLogout } from "../auth/logout";
import { rateLimit } from "./rate-limit";
import { trustedAuthHeaders } from "./client-ip";
import { FOLLOW_UP_SCOPE, SCOPE } from "../modules/hub/protocol";
import { lookup, oauth } from "../modules/hub/routes";
import { API_MODULES } from "../modules";
import eventGuests from "../modules/events/public";
import health from "../modules/health/routes";
import { publicNotFound, publicSite } from "../public";
import { allowFormEmbedding, EMBEDDABLE_PATHS } from "../modules/forms/embed";
import { mountMcp } from "../mcp/routes";
import { errorForLog, logger } from "../logger";
import { config } from "../config";
import { errorReportingSources } from "../error-reporting";

/** API responses can contain private records, session data or credentials. */
const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  // Set the default on the final response, including Responses returned by SDK handlers.
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
};

export function createApp() {
  const app = new Hono<AppEnv>();
  app.use("*", requestId, requestLog);
  app.use("/api/*", noStore);
  app.use("/oauth/hub/*", noStore);
  app.use("/mcp", noStore);
  // Before secureHeaders, so it can relax the frame policy of public form pages afterwards.
  app.use(EMBEDDABLE_PATHS, allowFormEmbedding);
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
        fontSrc: ["'self'", "data:"],
        connectSrc: ["'self'", ...errorReportingSources()],
        formAction: ["'self'", ...(config().OIDC_ISSUER ? [new URL(config().OIDC_ISSUER!).origin] : [])],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
      },
      referrerPolicy: "strict-origin-when-cross-origin",
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.onError((error, c) => {
    if (error instanceof AppError) {
      return c.json(
        { error: { code: error.code, message: error.message, fields: error.fields } },
        error.status,
      );
    }
    if (error instanceof ZodError) {
      return c.json(
        {
          error: {
            code: "validation_error",
            message: "Check the highlighted fields",
            fields: zodFieldErrors(error),
          },
        },
        422,
      );
    }
    if (error instanceof HTTPException) {
      return c.json(
        {
          error: { code: error.status === 413 ? "payload_too_large" : "bad_request", message: error.message },
        },
        error.status,
      );
    }
    const details = {
      err: errorForLog(error),
      requestId: c.get("requestId"),
      route: `${c.req.method} ${routePath(c)}`,
    };
    if (isRefusedValue(error)) {
      logger.warn(details, "the database refused a value");
      return c.json(
        {
          error: {
            code: "validation_error",
            message: "A value can't be used. Check for unusual characters, dates or numbers.",
          },
        },
        422,
      );
    }
    logger.error(details, "unhandled error");
    return c.json({ error: { code: "internal_error", message: "Something went wrong. Try again." } }, 500);
  });

  app.route("/", health);

  if (config().IAM_NATIVE) {
    app.post(
      "/api/auth/backchannel-logout",
      bodyLimit({ maxSize: 20_000 }),
      rateLimit("iam-logout", 1200, 60),
      async (c) => {
        if (
          c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
          "application/x-www-form-urlencoded"
        )
          return c.body(null, 400);
        const tokens = new URLSearchParams(await c.req.text()).getAll("logout_token");
        return c.body(null, tokens.length === 1 && (await backchannelLogout(tokens[0]!)) ? 200 : 400);
      },
    );
  }
  app.post("/api/auth/*", bodyLimit({ maxSize: 1024 * 1024 }));
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    // Preserve existing provider redirect URIs while routing OIDC through
    // the verified staff flow. Do not expose alternative credential paths.
    const url = new URL(c.req.raw.url);
    if (url.pathname === "/api/auth/sign-in/social" && c.req.method === "POST")
      url.pathname = "/api/auth/staff-oidc/start";
    else if (config().oidcEnabled && url.pathname === "/api/auth/sign-out" && c.req.method === "POST")
      url.pathname = "/api/auth/staff-oidc/sign-out";
    else if (url.pathname === "/api/auth/callback/oidc" && c.req.method === "GET")
      url.pathname = "/api/auth/staff-oidc/callback";
    else if (
      url.pathname !== "/api/auth/sign-out" &&
      (await activePolicy(getDb()))?.policy.mode !== "migration"
    )
      return c.json({ message: "Sign in with the configured provider." }, 403);
    // Replace any client-supplied value with the address the app trusts.
    const headers = trustedAuthHeaders(c);
    const body = c.req.method === "GET" ? undefined : c.req.raw.body;
    return auth().handler(
      new Request(url, {
        method: c.req.method,
        headers,
        body,
        duplex: "half",
        signal: c.req.raw.signal,
      } as RequestInit),
    );
  });

  app.route("/oauth/hub", oauth);
  app.route("/api/v1/hooks/switcher", switcherHooks);
  const api = new OpenAPIHono<AppEnv>();
  api.route("/hub", lookup);
  // API keys: per-key rate limit, then Idempotency-Key replays (docs/api.md).
  api.use("*", sameOrigin, authenticate, apiKeyRateLimit, requestSize, checkModule, idempotency);
  for (const module of API_MODULES) api.route("/", module);
  api.openAPIRegistry.registerComponent("securitySchemes", "session", {
    type: "apiKey",
    in: "cookie",
    name: "crm.session_token",
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "apiKey", { type: "http", scheme: "bearer" });
  api.openAPIRegistry.registerComponent("securitySchemes", "hubGrant", {
    type: "oauth2",
    flows: {
      authorizationCode: {
        authorizationUrl: config().APP_URL + "/oauth/hub/authorize",
        tokenUrl: config().APP_URL + "/oauth/hub/token",
        scopes: {
          [FOLLOW_UP_SCOPE]: "List, complete and reschedule your own follow-ups",
          [SCOPE]: "Look up contact names and IDs as the approving CRM user",
        },
      },
    },
  });
  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: `${config().APP_NAME} API`,
      version: "1",
      description:
        "REST API of the CRM. Authenticate with a session cookie or `Authorization: Bearer <API key>`. Hub operations require a personal OAuth grant.",
    },
    servers: [{ url: `${config().APP_URL}/api/v1` }],
  });
  app.route("/api/v1", api);
  app.all("/api/*", (c) => c.json({ error: { code: "not_found", message: "Not found" } }, 404));

  mountMcp(app);
  app.route("/public/event-api", eventGuests);
  app.route("/", publicSite());
  app.all("/public/*", publicNotFound);
  app.route("/", webApp());
  return app;
}
