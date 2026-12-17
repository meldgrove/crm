import type { ApiError as ApiErrorBody } from "@crm/shared/api/common";

export function verifyPasskey() {
  window.dispatchEvent(new Event("crm:verify"));
}

/** An error response of the API, with its status, code and field messages. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string[]>,
  ) {
    super(message);
    this.name = "ApiError";
    if (code === "reauth_required") verifyPasskey();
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

/** A request outside `api` found the session ended (the update button's routes). */
export function sessionEnded() {
  onUnauthorized?.();
}

type RequestOptions = { query?: Query; body?: unknown; signal?: AbortSignal; accept?: string };

/** Sends a request. Throws an `ApiError` for an error response; a 401 also reports the ended session. */
async function send(method: string, path: string, options: RequestOptions): Promise<Response> {
  const accept = options.accept ?? "application/json";
  const response = await fetch(apiUrl(path, options.query), {
    method,
    credentials: "same-origin",
    headers: options.body === undefined ? { accept } : { accept, "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  if (response.ok) return response;
  const error = ((await readJson(response)) as ApiErrorBody | null)?.error;
  if (response.status === 401) onUnauthorized?.();
  throw new ApiError(
    response.status,
    error?.code ?? "internal_error",
    error?.message ?? `Request failed (${response.status})`,
    error?.fields,
  );
}

/** The JSON of a response; null when it is empty or something else. */
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const response = await send(method, path, options);
  return (response.status === 204 ? undefined : await readJson(response)) as T;
}

/**
 * Posts a request and saves the file the server returns, under the server's
 * name for it or else `fallbackName`. CSV gets a byte order mark, so
 * spreadsheet programs open it as UTF-8 (`text()` already drops one the server
 * may have sent).
 */
async function download(path: string, body: unknown, fallbackName: string): Promise<void> {
  const response = await send("POST", path, { body, accept: "text/csv, application/json" });
  const csv = response.headers.get("content-type")?.startsWith("text/csv");
  const blob = csv
    ? new Blob([`\uFEFF${await response.text()}`], { type: "text/csv;charset=utf-8" })
    : await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  saveFile(blob, /filename="([^"]+)"/i.exec(disposition)?.[1] ?? fallbackName);
}

/** Offers a blob as a file download. */
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Typed calls to the REST API. Types come from @crm/shared/api/*. */
export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>("GET", path, { query, signal }),
  post: <T>(path: string, body?: unknown, query?: Query) =>
    request<T>("POST", path, { body: body ?? {}, query }),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, { body: body ?? {} }),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, { body: body ?? {} }),
  delete: <T = void>(path: string, body?: unknown) => request<T>("DELETE", path, { body }),
  download,
};

/** A user-facing message for any error. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong";
}
