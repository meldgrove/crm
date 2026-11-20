import { createRoute, z } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import { bulkActionSchema, bulkResultSchema, recordListSchema } from "@crm/shared/api/records";
import {
  boardStagePageSchema,
  boardStageQuerySchema,
  dealBoardQuerySchema,
  dealBoardSchema,
  dealContactInputSchema,
  dealContactPatchSchema,
  dealCreateSchema,
  dealExportRequestSchema,
  dealListQuerySchema,
  dealMoveSchema,
  dealPatchSchema,
  dealSchema,
  orderSchema,
  pipelineCreateSchema,
  pipelineListSchema,
  pipelinePatchSchema,
  pipelineSchema,
  relatedDealsQuerySchema,
  relatedDealsSchema,
  stageHistorySchema,
  stageInputSchema,
  stagePatchSchema,
} from "@crm/shared/api/deals";
import { authenticated, conflictResponse, createRouter, errors, json, jsonBody } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  createPipeline,
  createStage,
  deletePipeline,
  deleteStage,
  listPipelines,
  reorderPipelines,
  reorderStages,
  updatePipeline,
  updateStage,
} from "./pipelines";
import {
  addDealContact,
  bulkDeals,
  createDeal,
  deleteDeal,
  getDeal,
  moveDeal,
  removeDealContact,
  restoreDeal,
  stageHistory,
  updateDeal,
  updateDealContact,
} from "./service";
import { exportDeals, listDeals, relatedDeals } from "./listing";
import { boardStagePage, dealBoard } from "./board";

/** REST routes of the deals module (deals, pipelines and stages), mounted under /api/v1. */
const router = createRouter();
const tags = ["Deals"];
const pipelineTags = ["Pipelines"];
const linkParams = idParamSchema.extend({ linkId: z.uuid() });
const stageParams = z.object({ stageId: z.uuid() });

// ── Pipelines ────────────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/pipelines",
    tags: pipelineTags,
    summary: "Pipelines with their stages in order",
    description:
      "Readable by every signed-in person and API key. Deal counts are included for administrators.",
    security: authenticated,
    responses: { 200: json(pipelineListSchema), ...errors },
  }),
  async (c) => c.json(await listPipelines(ctx(c)), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/pipelines",
    tags: pipelineTags,
    summary: "Create a pipeline with its stages (administrators)",
    description: "At least one stage must be open.",
    security: authenticated,
    request: { body: jsonBody(pipelineCreateSchema) },
    responses: { 200: json(pipelineSchema), ...errors },
  }),
  async (c) => c.json(await createPipeline(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/pipelines/order",
    tags: pipelineTags,
    summary: "Reorder pipelines (administrators); send every pipeline id",
    security: authenticated,
    request: { body: jsonBody(orderSchema) },
    responses: { 200: json(pipelineListSchema), ...errors },
  }),
  async (c) => c.json(await reorderPipelines(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/pipelines/{id}",
    tags: pipelineTags,
    summary: "Change a pipeline's name, description, active flag or order (administrators)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(pipelinePatchSchema) },
    responses: { 200: json(pipelineSchema), ...errors },
  }),
  async (c) => c.json(await updatePipeline(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/pipelines/{id}",
    tags: pipelineTags,
    summary: "Delete a pipeline without deals (administrators)",
    description: "409 when the pipeline has deals, deleted ones included: deactivate it instead.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors, ...conflictResponse },
  }),
  async (c) => {
    await deletePipeline(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/pipelines/{id}/stages",
    tags: pipelineTags,
    summary: "Add a stage at the end of a pipeline (administrators)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(stageInputSchema) },
    responses: { 200: json(pipelineSchema), ...errors },
  }),
  async (c) => c.json(await createStage(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "put",
    path: "/pipelines/{id}/stages/order",
    tags: pipelineTags,
    summary: "Reorder a pipeline's stages (administrators); send every stage id",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(orderSchema) },
    responses: { 200: json(pipelineSchema), ...errors },
  }),
  async (c) => c.json(await reorderStages(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/stages/{id}",
    tags: pipelineTags,
    summary: "Change a stage's name, probability, color or kind (administrators)",
    description:
      "The last open stage stays open; a stage with active deals keeps its kind (409). Returns the pipeline.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(stagePatchSchema) },
    responses: { 200: json(pipelineSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateStage(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/stages/{id}",
    tags: pipelineTags,
    summary: "Delete a stage without active deals (administrators)",
    description:
      "409 naming the number of active deals; the last open stage can't be deleted. Deleted deals in the stage move to the first open stage and lose their close date. Returns the pipeline.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(pipelineSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await deleteStage(ctx(c), c.req.valid("param").id), 200),
);

// ── Deals: collection ────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/deals",
    tags,
    summary: "List deals: search, filters, sort, columns and pages, optionally of one pipeline",
    description:
      "`filter` is a JSON FilterState, `columns` comma-separated field keys (see `GET /metadata/deal/fields`).",
    security: authenticated,
    request: { query: dealListQuerySchema },
    responses: { 200: json(recordListSchema), ...errors },
  }),
  async (c) => c.json(await listDeals(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/deals",
    tags,
    summary: "Create a deal",
    description:
      "Probability defaults to the stage's, currency to the organization's. A deal created in a won or lost stage is closed today. Linking `contacts` needs read access to each (API keys: `contacts:read` too).",
    security: authenticated,
    request: { body: jsonBody(dealCreateSchema) },
    responses: { 200: json(dealSchema), ...errors },
  }),
  async (c) => c.json(await createDeal(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/deals/board",
    tags,
    summary: "The board of a pipeline: per stage the count, totals and the first cards",
    security: authenticated,
    request: { query: dealBoardQuerySchema },
    responses: { 200: json(dealBoardSchema), ...errors },
  }),
  async (c) => c.json(await dealBoard(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/deals/board/stage/{stageId}",
    tags,
    summary: "More cards of one board column (pass the column's `nextCursor`)",
    security: authenticated,
    request: { params: stageParams, query: boardStageQuerySchema },
    responses: { 200: json(boardStagePageSchema), ...errors },
  }),
  async (c) => c.json(await boardStagePage(ctx(c), c.req.valid("param").stageId, c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/deals/related",
    tags,
    summary: "Deals of a contact (linked through deal contacts) or of an organization",
    description:
      "Send `contactId` or `organizationId`. Only deals the principal can read. With `contactId`, API keys need `contacts:read` too.",
    security: authenticated,
    request: { query: relatedDealsQuerySchema },
    responses: { 200: json(relatedDealsSchema), ...errors },
  }),
  async (c) => c.json(await relatedDeals(ctx(c), c.req.valid("query")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/deals/bulk",
    tags,
    summary: "Add or remove tags, set owner or team, or delete selected deals",
    security: authenticated,
    request: { body: jsonBody(bulkActionSchema) },
    responses: { 200: json(bulkResultSchema), ...errors },
  }),
  async (c) => c.json(await bulkDeals(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/deals/export",
    tags,
    summary: "Export the list as CSV (at most 10,000 rows)",
    description: "An amount column brings the `Currency` column when `columns` leaves it out.",
    security: authenticated,
    request: { body: jsonBody(dealExportRequestSchema) },
    responses: {
      200: { description: "CSV file", content: { "text/csv": { schema: z.string() } } },
      ...errors,
    },
  }),
  async (c) => {
    const file = await exportDeals(ctx(c), c.req.valid("json"));
    return c.body(file.csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
    });
  },
);

// ── Deals: one deal ──────────────────────────────────────────────────────

router.openapi(
  createRoute({
    method: "get",
    path: "/deals/{id}",
    tags,
    summary: "A deal",
    description: "`contacts` lists only contacts you can read (API keys: with `contacts:read`).",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(dealSchema), ...errors },
  }),
  async (c) => c.json(await getDeal(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/deals/{id}",
    tags,
    summary: "Change a deal; send `version` to detect concurrent edits",
    description: "A new `stageId` moves the deal like `POST /deals/{id}/move`.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(dealPatchSchema) },
    responses: { 200: json(dealSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await updateDeal(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/deals/{id}",
    tags,
    summary: "Delete a deal (it can be restored)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...errors },
  }),
  async (c) => {
    await deleteDeal(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "post",
    path: "/deals/{id}/restore",
    tags,
    summary: "Restore a deleted deal",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(dealSchema), ...errors },
  }),
  async (c) => c.json(await restoreDeal(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/deals/{id}/move",
    tags,
    summary: "Move a deal to another stage, or with `pipelineId` to another pipeline",
    description:
      "Writes the stage history and a timeline entry, sets the close date for won and lost stages (clears it for open ones), takes the new stage's probability when the deal had the old stage's, and sends `deal.stage_changed`. `afterId` sets the board position.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(dealMoveSchema) },
    responses: { 200: json(dealSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await moveDeal(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/deals/{id}/history/stages",
    tags,
    summary: "The stages a deal went through, newest first, with the time spent in each",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(stageHistorySchema), ...errors },
  }),
  async (c) => c.json(await stageHistory(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/deals/{id}/contacts",
    tags,
    summary: "Link a contact to the deal with a role",
    description:
      "Needs read access to the contact. API keys need `contacts:read` too, here and on the other `/deals/{id}/contacts` endpoints.",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(dealContactInputSchema) },
    responses: { 200: json(dealSchema), ...errors, ...conflictResponse },
  }),
  async (c) => c.json(await addDealContact(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/deals/{id}/contacts/{linkId}",
    tags,
    summary: "Change a linked contact's role",
    security: authenticated,
    request: { params: linkParams, body: jsonBody(dealContactPatchSchema) },
    responses: { 200: json(dealSchema), ...errors },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid("param");
    return c.json(await updateDealContact(ctx(c), id, linkId, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/deals/{id}/contacts/{linkId}",
    tags,
    summary: "Unlink a contact from the deal",
    security: authenticated,
    request: { params: linkParams },
    responses: { 200: json(dealSchema), ...errors },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid("param");
    return c.json(await removeDealContact(ctx(c), id, linkId), 200);
  },
);

export default router;
