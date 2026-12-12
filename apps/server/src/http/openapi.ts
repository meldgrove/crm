import { OpenAPIHono, type Hook } from "@hono/zod-openapi";
import { type z } from "zod";
import { apiErrorSchema } from "@crm/shared/api/common";
import type { AppEnv } from "./env";
import { validationError } from "./errors";

/** Field path → messages, from a zod error. */
export function zodFieldErrors(error: z.ZodError): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "_";
    (fields[key] ??= []).push(issue.message);
  }
  return fields;
}

/** A body checked as the routes check theirs, for the operator command. */
export function parseInput<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw validationError(zodFieldErrors(parsed.error));
  return parsed.data;
}

const validationHook: Hook<unknown, AppEnv, string, unknown> = (result, c) => {
  if (!result.success) {
    return c.json(
      {
        error: {
          code: "validation_error",
          message: "Check the highlighted fields",
          fields: zodFieldErrors(result.error),
        },
      },
      422,
    );
  }
};

/** A router for one module. Route paths are relative to /api/v1. */
export function createRouter() {
  return new OpenAPIHono<AppEnv>({ defaultHook: validationHook });
}

/** A JSON response for `responses`. */
export function json<T extends z.ZodType>(schema: T, description = "OK") {
  return { description, content: { "application/json": { schema } } } as const;
}

/** A required JSON request body for `request.body`. */
export function jsonBody<T extends z.ZodType>(schema: T) {
  return { required: true, content: { "application/json": { schema } } } as const;
}

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: apiErrorSchema } },
});

/** The error responses every authenticated route can return. Spread into `responses`. */
export const errors = {
  401: errorResponse("Not signed in or invalid API key"),
  403: errorResponse("Not allowed"),
  404: errorResponse("Not found"),
  422: errorResponse("Invalid input"),
} as const;

export const conflictResponse = { 409: errorResponse("Conflict with the current state") } as const;

/** Security requirement of authenticated routes. */
export const authenticated: Record<string, string[]>[] = [{ session: [] }, { apiKey: [] }];
