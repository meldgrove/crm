import type { ApiError as ApiErrorBody } from "@crm/shared/api/common";

/** An error response of the API, with its status, code, field messages and the parsed body. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string[]>,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Query = Record<string, string | number | boolean | null | undefined | string[]>;

/** Builds `/api/v1<path>?<query>`, skipping empty values and repeating array values. */
export function apiUrl(path: string, query?: Query): string {
  const url = new URL(`/api/v1${path}`, window.location.origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, item);
    else url.searchParams.set(key, String(value));
  }
  return url.pathname + url.search;
}

let onUnauthorized: (() => void) | undefined;

/** Called when the session has ended (401), e.g. to show the sign-in page. */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

type Options = { query?: Query; body?: unknown; signal?: AbortSignal };

function send(method: string, path: string, options: Options, redirect: RequestRedirect) {
  return fetch(apiUrl(path, options.query), {
    method,
    credentials: "same-origin",
    headers:
      options.body === undefined
        ? { accept: "application/json" }
        : { accept: "application/json", "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect,
    signal: options.signal,
  });
}

/** The JSON of an answer; null when it has none or is not JSON. */
async function readJson(response: Response): Promise<{ text: string; data: unknown }> {
  const text = await response.text();
  try {
    return { text, data: text ? JSON.parse(text) : null };
  } catch {
    return { text, data: null };
  }
}

/** The ApiError of an error answer (the API's `{ error: { code, message, fields } }`). */
export function apiError(status: number, data: unknown): ApiError {
  const body = data as ApiErrorBody | null;
  return new ApiError(
    status,
    body?.error?.code ?? "internal_error",
    body?.error?.message ?? `Request failed (${status})`,
    body?.error?.fields,
    data,
  );
}

async function request<T>(method: string, path: string, options: Options = {}): Promise<T> {
  const response = await send(method, path, options, "follow");
  if (response.status === 204) return undefined as T;
  const { data } = await readJson(response);
  if (!response.ok) {
    if (response.status === 401) onUnauthorized?.();
    throw apiError(response.status, data);
  }
  return data as T;
}

/**
 * A proxy in front of the CRM answered with a redirect or a web page instead
 * of JSON: it wants the person to sign in there.
 */
export class SignInRedirectError extends Error {
  constructor() {
    super("Sign in again to continue.");
    this.name = "SignInRedirectError";
  }
}

/**
 * Calls the API for an answer whose status code matters, without following
 * redirects: the status and the JSON body (null: none, or not JSON) of every
 * answer, errors included (401 still calls the unauthorized handler). Throws
 * `SignInRedirectError` for a redirect or a web page in place of JSON, and
 * whatever `fetch` or reading the body throws (network errors, aborts),
 * except that a 202 keeps its status when its body fails.
 */
export async function sendRaw(
  method: string,
  path: string,
  options: Options = {},
): Promise<{ status: number; data: unknown }> {
  const response = await send(method, path, options, "manual");
  if (
    response.type === "opaqueredirect" ||
    response.redirected ||
    (response.status >= 300 && response.status < 400)
  ) {
    throw new SignInRedirectError();
  }
  // A 202 took the request, whatever happens to its body (it breaks off, or stalls until an abort);
  // any other answer whose body fails throws that error (a timeout stays a timeout).
  const { text, data } = await readJson(response).catch((error: unknown) => {
    if (response.status !== 202) throw error;
    return { text: "", data: null };
  });
  const html = /html/i.test(response.headers.get("content-type") ?? "") || /^\s*</.test(text);
  if (response.status === 200 && data === null && html) throw new SignInRedirectError();
  if (response.status === 401) onUnauthorized?.();
  return { status: response.status, data };
}

/** Typed calls to the REST API. Types come from @crm/shared/api/*. */
export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>("GET", path, { query, signal }),
  post: <T>(path: string, body?: unknown, query?: Query) =>
    request<T>("POST", path, { body: body ?? {}, query }),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, { body: body ?? {} }),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, { body: body ?? {} }),
  delete: <T = void>(path: string, query?: Query) => request<T>("DELETE", path, { query }),
};

/** A user-facing message for any error. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong";
}
