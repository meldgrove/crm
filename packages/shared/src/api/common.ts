import { z } from "zod";

/** The body of every error response. */
export const apiErrorSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      /** Field-level messages for validation errors, keyed by field path. */
      fields: z.record(z.string(), z.array(z.string())).optional(),
    }),
  })
  .meta({ id: "Error" });
export type ApiError = z.infer<typeof apiErrorSchema>;

export const ERROR_CODES = [
  "bad_request",
  "validation_error",
  "unauthorized",
  "reauth_required",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "payload_too_large",
  "internal_error",
  "unavailable",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const idParamSchema = z.object({ id: z.uuid() });

export const SORT_DIRECTIONS = ["asc", "desc"] as const;

/** Query parameters shared by record lists. */
export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  sort: z.string().max(200).optional(),
  direction: z.enum(SORT_DIRECTIONS).optional(),
  /** JSON-encoded FilterState. */
  filter: z.string().max(20_000).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export function listResponseSchema<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  });
}
export type ListResponse<T> = { items: T[]; total: number; page: number; pageSize: number };

export const actorSchema = z
  .object({
    kind: z.enum(["user", "api_key", "import", "public_form", "public_registration", "system", "unknown"]),
    id: z.string().nullable(),
    label: z.string().nullable(),
  })
  .meta({ id: "Actor" });

export const okSchema = z.object({ ok: z.literal(true) });
