import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { idParamSchema } from "@crm/shared/api/common";
import {
  IMPORT_LIMITS,
  IMPORT_TYPES,
  importCommitSchema,
  importFieldsSchema,
  importResultSchema,
  importReviewSchema,
  importRunFinishSchema,
  importRunListSchema,
  importRunSchema,
  importRunStartSchema,
} from "@crm/shared/api/imports";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import { AppError } from "../../http/errors";
import {
  commitImport,
  finishImportRun,
  importFields,
  listImportRuns,
  reviewImport,
  startImportRun,
} from "./service";

/** REST routes of the imports module, mounted under /api/v1. Administrators only. */
const router = createRouter();
const tags = ["Imports"];
const typeParams = z.object({ type: z.enum(IMPORT_TYPES) });

const tooLarge = {
  413: {
    description: "The request is larger than 3 MB",
    content: {
      "application/json": {
        schema: z.object({ error: z.object({ code: z.string(), message: z.string() }) }),
      },
    },
  },
} as const;

// Review and commit requests carry at most 3 MB of rows.
router.use(
  "/imports/:type/*",
  bodyLimit({
    maxSize: IMPORT_LIMITS.batchBytes,
    onError: () => {
      throw new AppError(413, "payload_too_large", "Send at most 3 MB of rows per request");
    },
  }),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/imports/{type}/fields",
    tags,
    summary: "Fields a CSV column can be mapped to, with their formats",
    description:
      "Core fields by name and active custom fields as `custom.<key>`, with the expected cell format and an example.",
    security: authenticated,
    request: { params: typeParams, query: z.object({ repeat: z.enum(["true", "false"]).optional() }) },
    responses: { 200: json(importFieldsSchema), ...errors },
  }),
  async (c) =>
    c.json(
      await importFields(ctx(c), c.req.valid("param").type, c.req.valid("query").repeat === "true"),
      200,
    ),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/imports/{type}/review",
    tags,
    summary: "Check rows with the current rules without saving anything",
    description:
      "At most 500 rows and 3 MB per request. With a source, map externalId and review creates, updates and unchanged rows. Return reviewToken per accepted row at commit. Pass the `keys` of valid rows of earlier batches in `seen` to find duplicates within the file.",
    security: authenticated,
    request: { params: typeParams, body: jsonBody(importReviewSchema) },
    responses: { 200: json(importResultSchema), ...errors, ...tooLarge },
  }),
  async (c) => c.json(await reviewImport(ctx(c), c.req.valid("param").type, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/imports/{type}/commit",
    tags,
    summary: "Save reviewed rows",
    description:
      "At most 500 rows and 3 MB per request. Each row is saved on its own: a failing row does not undo the others. For repeat imports send source, runId and each reviewToken. Retry with the identical request.",
    security: authenticated,
    request: { params: typeParams, body: jsonBody(importCommitSchema) },
    responses: { 200: json(importResultSchema), ...errors, ...conflictResponse, ...tooLarge },
  }),
  async (c) => c.json(await commitImport(ctx(c), c.req.valid("param").type, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/imports/runs",
    tags,
    summary: "The latest imports, newest first",
    security: authenticated,
    responses: { 200: json(importRunListSchema), ...errors },
  }),
  async (c) => c.json(await listImportRuns(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/imports/runs",
    tags,
    summary: "Start an import (its entry in the history)",
    security: authenticated,
    request: { body: jsonBody(importRunStartSchema) },
    responses: { 200: json(importRunSchema), ...errors },
  }),
  async (c) => c.json(await startImportRun(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/imports/runs/{id}/finish",
    tags,
    summary: "Finish an import",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(importRunFinishSchema) },
    responses: { 200: json(importRunSchema), ...errors },
  }),
  async (c) => c.json(await finishImportRun(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

export default router;
