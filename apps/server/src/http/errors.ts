import type { ErrorCode } from "@crm/shared/api/common";

/**
 * An error with an HTTP status and a stable code. Services throw these; the
 * app's error handler turns them into `{ error: { code, message, fields } }`.
 * Messages are shown to users: keep them short and free of internal details.
 */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: Record<string, string[]>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string) => new AppError(400, "bad_request", message);
export const unauthorized = (message = "Sign in to continue") => new AppError(401, "unauthorized", message);
export const forbidden = (message = "You don't have permission to do this") =>
  new AppError(403, "forbidden", message);
/** Also used for records the principal cannot read, so their existence does not leak. */
export const notFound = (message = "Not found") => new AppError(404, "not_found", message);
export const conflict = (message: string) => new AppError(409, "conflict", message);
export const tooManyRequests = (message = "Too many requests. Try again later.") =>
  new AppError(429, "rate_limited", message);

export function validationError(fields: Record<string, string[]>, message = "Check the highlighted fields") {
  return new AppError(422, "validation_error", message, fields);
}

/** Single-field validation error. */
export function fieldError(field: string, message: string) {
  return validationError({ [field]: [message] }, message);
}

/**
 * A value PostgreSQL can't store or compare, such as a NUL character, the year
 * 0 or a number out of range: the request is wrong, not the server.
 */
const REFUSED_VALUE_CODES = new Set(["22003", "22007", "22008", "22021", "22P02", "22P05"]);

export function isRefusedValue(error: unknown): boolean {
  return REFUSED_VALUE_CODES.has(databaseErrorCode(error) ?? "");
}

/** The SQLSTATE of a database error, also when Drizzle wrapped it (`cause`). */
export function databaseErrorCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 3 && current instanceof Error; depth += 1) {
    const { code } = current as { code?: unknown };
    if (typeof code === "string") return code;
    current = current.cause;
  }
  return undefined;
}
