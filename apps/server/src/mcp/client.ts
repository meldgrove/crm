/**
 * The MCP tools call the REST API in-process, as the caller: every request
 * carries the caller's `Authorization` header and runs through the same
 * middleware and services as an HTTP request (authentication, scopes,
 * access, validation, rate limit, idempotency, audit, webhooks).
 */

/** Hands a request to the application (its `fetch`). */
export type ApiDispatch = (request: Request) => Promise<Response>;

/** An error answer of the API: status, stable code, a message for people, field messages. */
export class ApiCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string[]>,
  ) {
    super(message);
    this.name = "ApiCallError";
  }
}

export type Query = Record<string, string | number | undefined | null>;

export type ApiClient = {
  get<T = unknown>(path: string, query?: Query): Promise<T>;
  post<T = unknown>(path: string, body: unknown, options?: WriteOptions): Promise<T>;
  patch<T = unknown>(path: string, body: unknown, options?: WriteOptions): Promise<T>;
  put<T = unknown>(path: string, body: unknown, options?: WriteOptions): Promise<T>;
  /** A public API document (no credentials sent, so it does not count against the key's rate limit). */
  getPublic<T = unknown>(path: string): Promise<T>;
};

export type WriteOptions = { idempotencyKey?: string };

/** Request headers passed on from the MCP request to every API call. */
const FORWARDED = ["authorization", "x-forwarded-for"] as const;

/**
 * A client for `/api/v1` on behalf of the MCP request `incoming`. Calls go to
 * `dispatch` with the incoming request's origin and credentials, and the
 * request id of the MCP request (so logs tie them together).
 */
export function apiClient(dispatch: ApiDispatch, incoming: Request, requestId?: string): ApiClient {
  const origin = new URL(incoming.url).origin;
  const base: Record<string, string> = { accept: "application/json" };
  for (const name of FORWARDED) {
    const value = incoming.headers.get(name);
    if (value) base[name] = value;
  }
  if (requestId) base["x-request-id"] = requestId;
  const agent = incoming.headers.get("user-agent");
  base["user-agent"] = agent ? `${agent} (MCP)`.slice(0, 500) : "MCP client";

  async function call<T>(
    method: string,
    path: string,
    options: { query?: Query; body?: unknown; idempotencyKey?: string; anonymous?: boolean } = {},
  ): Promise<T> {
    const url = new URL(`/api/v1${path}`, origin);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    const headers = new Headers(base);
    if (options.anonymous) headers.delete("authorization");
    if (options.idempotencyKey) headers.set("idempotency-key", options.idempotencyKey);
    let body: string | undefined;
    if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    }
    const response = await dispatch(new Request(url, { method, headers, body }));
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      const error = (
        data as { error?: { code?: string; message?: string; fields?: Record<string, string[]> } }
      )?.error;
      throw new ApiCallError(
        response.status,
        error?.code ?? "internal_error",
        error?.message ?? `The request failed (${response.status})`,
        error?.fields,
      );
    }
    return data as T;
  }

  return {
    get: (path, query) => call("GET", path, { query }),
    post: (path, body, options) => call("POST", path, { body, ...options }),
    patch: (path, body, options) => call("PATCH", path, { body, ...options }),
    put: (path, body, options) => call("PUT", path, { body, ...options }),
    getPublic: (path) => call("GET", path, { anonymous: true }),
  };
}
