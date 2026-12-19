import { moduleEnabled } from "../core/modules";
import { Hono, type Context } from "hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { AppEnv } from "../http/env";
import { authenticate } from "../http/middleware";
import { consumeRateLimit } from "../http/rate-limit";
import { getDb } from "../db/client";
import { config } from "../config";
import { apiClient } from "./client";
import { createMcpServer } from "./server";

/**
 * The Model Context Protocol endpoint for AI agents, at /mcp (docs/mcp.md).
 *
 * - Streamable HTTP transport, stateless: every POST gets a new server and
 *   transport; answers are JSON. GET (event streams) and DELETE (sessions)
 *   answer 405.
 * - API keys only (`Authorization: Bearer`): anything else answers 401 with
 *   a JSON-RPC error.
 * - Tools call the REST API in-process with the caller's credentials, so
 *   each tool call counts once against the key's API rate limit, like a
 *   direct API call. MCP messages themselves (initialize, tools/list, …)
 *   count against a separate bucket of the same size per key.
 */

/** Hands a request to the application, with the bindings of the request being served. */
export type AppFetch = (request: Request, env: object | undefined) => Response | Promise<Response>;

/** JSON-RPC error codes from the implementation-defined server range. */
const UNAUTHORIZED = -32001;
const FORBIDDEN = -32003;
const RATE_LIMITED = -32029;
const METHOD_NOT_ALLOWED = -32000;

function rpcError(
  c: Context<AppEnv>,
  status: 401 | 403 | 405 | 429,
  code: number,
  message: string,
  headers: Record<string, string> = {},
) {
  return c.json({ jsonrpc: "2.0", error: { code, message }, id: null }, status, headers);
}

export function mcpRoutes(fetch: AppFetch) {
  const mcp = new Hono<AppEnv>();

  mcp.post("/", async (c) => {
    const principal = c.get("principal");
    if (!principal || principal.kind !== "api_key" || c.get("authVia") !== "api_key") {
      return rpcError(c, 401, UNAUTHORIZED, "Authenticate with an API key: Authorization: Bearer <key>", {
        "WWW-Authenticate": 'Bearer realm="mcp"',
      });
    }
    const limit = config().API_RATE_LIMIT_PER_MINUTE;
    if (limit > 0) {
      const result = await consumeRateLimit(getDb(), `mcp:${principal.id}`, limit, 60);
      if (!result.allowed) {
        return rpcError(c, 429, RATE_LIMITED, "Too many requests for this API key. Try again later.", {
          "Retry-After": String(result.retryAfterSeconds),
        });
      }
    }

    // The node server's bindings (socket address for the client IP).
    const env = c.env as object | undefined;
    const api = apiClient(async (request) => fetch(request, env), c.req.raw, c.get("requestId"));
    const server = createMcpServer(api, await moduleEnabled("deals"));
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  });

  mcp.all("/", (c) =>
    rpcError(
      c,
      405,
      METHOD_NOT_ALLOWED,
      "Method not allowed: this server is stateless; send POST requests.",
      {
        Allow: "POST",
      },
    ),
  );

  return mcp;
}

/** Mounts /mcp on the app; tools call the app's own /api/v1 through `app.fetch`. */
export function mountMcp(app: Hono<AppEnv>) {
  const allowedOrigin = new URL(config().APP_URL).origin;
  app.use(
    "/mcp",
    async (c, next) => {
      // Validate browser origins against the configured URL to guard against DNS rebinding.
      const origin = c.req.header("origin");
      if (origin !== undefined && origin !== allowedOrigin) {
        return rpcError(c, 403, FORBIDDEN, "Origin is not allowed");
      }
      await next();
    },
    authenticate,
  );
  app.route(
    "/mcp",
    mcpRoutes((request, env) => app.fetch(request, env)),
  );
}
