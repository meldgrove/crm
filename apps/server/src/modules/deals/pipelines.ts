import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type {
  Order,
  Pipeline,
  PipelineCreate,
  PipelinePatch,
  Stage,
  StageInput,
  StagePatch,
} from "@crm/shared/api/deals";
import { OPTION_COLORS, type OptionColor } from "@crm/shared/custom-fields";
import type { DbOrTx } from "../../db/client";
import { deals, pipelineStages, pipelines } from "../../db/schema";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { conflict, notFound, validationError } from "../../http/errors";

/**
 * Pipelines and their stages. Everyone signed in reads them (deals need
 * them); only administrators change them. Rules: a pipeline always keeps at
 * least one open stage; a stage with active deals can't be deleted or change
 * its kind; a pipeline with deals can't be deleted (deactivate it instead).
 */

export type PipelineRow = typeof pipelines.$inferSelect;
export type StageRow = typeof pipelineStages.$inferSelect;

const color = (value: string): OptionColor =>
  (OPTION_COLORS as readonly string[]).includes(value) ? (value as OptionColor) : "gray";

export function presentStage(row: StageRow, dealCount?: number): Stage {
  return {
    id: row.id,
    pipelineId: row.pipelineId,
    name: row.name,
    displayOrder: row.displayOrder,
    probability: row.probability,
    color: color(row.color),
    kind: row.kind,
    ...(dealCount === undefined ? {} : { dealCount }),
  };
}

function presentPipeline(row: PipelineRow, stages: StageRow[], counts?: Map<string, number>): Pipeline {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    displayOrder: row.displayOrder,
    isActive: row.isActive,
    stages: stages.map((stage) => presentStage(stage, counts ? (counts.get(stage.id) ?? 0) : undefined)),
    ...(counts ? { dealCount: stages.reduce((sum, stage) => sum + (counts.get(stage.id) ?? 0), 0) } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Active deals per stage. */
async function dealCounts(db: DbOrTx, stageIds?: string[]): Promise<Map<string, number>> {
  if (stageIds && stageIds.length === 0) return new Map();
  const rows = await db
    .select({ stageId: deals.stageId, count: sql<number>`count(*)::int` })
    .from(deals)
    .where(and(isNull(deals.deletedAt), stageIds ? inArray(deals.stageId, stageIds) : undefined))
    .groupBy(deals.stageId);
  return new Map(rows.map((row) => [row.stageId, Number(row.count)]));
}

async function loadStages(db: DbOrTx, pipelineIds: string[]): Promise<StageRow[]> {
  if (pipelineIds.length === 0) return [];
  return db
    .select()
    .from(pipelineStages)
    .where(inArray(pipelineStages.pipelineId, pipelineIds))
    .orderBy(asc(pipelineStages.displayOrder), asc(pipelineStages.createdAt), asc(pipelineStages.id));
}

/** `GET /pipelines`: every pipeline with its stages in order. Counts only for administrators. */
export async function listPipelines(ctx: ServiceContext): Promise<{ items: Pipeline[] }> {
  const rows = await ctx.db
    .select()
    .from(pipelines)
    .orderBy(asc(pipelines.displayOrder), asc(pipelines.name), asc(pipelines.id));
  const stages = await loadStages(
    ctx.db,
    rows.map((row) => row.id),
  );
  const isAdmin = ctx.principal.kind === "user" && roleAtLeast(ctx.principal.role, "admin");
  const counts = isAdmin ? await dealCounts(ctx.db) : undefined;
  return {
    items: rows.map((row) =>
      presentPipeline(
        row,
        stages.filter((stage) => stage.pipelineId === row.id),
        counts,
      ),
    ),
  };
}

/** One pipeline with its stages (any principal; 404 when missing). */
export async function getPipeline(db: DbOrTx, id: string, withCounts = false): Promise<Pipeline> {
  const row = await loadPipelineRow(db, id);
  const stages = await loadStages(db, [id]);
  const counts = withCounts
    ? await dealCounts(
        db,
        stages.map((stage) => stage.id),
      )
    : undefined;
  return presentPipeline(row, stages, counts);
}

export async function loadPipelineRow(db: DbOrTx, id: string, forUpdate = false): Promise<PipelineRow> {
  const query = db.select().from(pipelines).where(eq(pipelines.id, id));
  const [row] = forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound("This pipeline no longer exists");
  return row;
}

export async function loadStageRow(db: DbOrTx, id: string): Promise<StageRow> {
  const [row] = await db.select().from(pipelineStages).where(eq(pipelineStages.id, id));
  if (!row) throw notFound("This stage no longer exists");
  return row;
}

/** Serializes changes to one pipeline's stages. */
async function lockPipeline(db: DbOrTx, pipelineId: string) {
  return loadPipelineRow(db, pipelineId, true);
}

const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

function stageValues(input: StageInput | StagePatch) {
  return {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.probability !== undefined ? { probability: input.probability } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
  };
}

function needsOpenStage() {
  return validationError(
    { stages: ["A pipeline needs at least one open stage"] },
    "A pipeline needs at least one open stage",
  );
}

// ── Pipelines ────────────────────────────────────────────────────────────

/** `POST /pipelines` (administrators): a pipeline with its stages, last in order. */
export async function createPipeline(ctx: ServiceContext, input: PipelineCreate): Promise<Pipeline> {
  requireAdmin(ctx);
  if (!input.stages.some((stage) => (stage.kind ?? "open") === "open")) throw needsOpenStage();
  const id = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('pipelines:order'))`);
    const [last] = await tx
      .select({ max: sql<number | null>`max(${pipelines.displayOrder})` })
      .from(pipelines);
    const [row] = await tx
      .insert(pipelines)
      .values({
        name: input.name.trim(),
        description: cleanText(input.description) ?? null,
        isActive: input.isActive ?? true,
        displayOrder: last?.max === null || last?.max === undefined ? 0 : Number(last.max) + 1,
      })
      .returning();
    const stages = await tx
      .insert(pipelineStages)
      .values(
        input.stages.map((stage, index) => ({
          pipelineId: row!.id,
          displayOrder: index,
          ...stageValues(stage),
          name: stage.name.trim(),
        })),
      )
      .returning();
    await audit(tx, ctx, {
      action: "create",
      entityType: "pipeline",
      entityId: row!.id,
      changes: {
        name: row!.name,
        isActive: row!.isActive,
        stages: stages.map((stage) => ({
          name: stage.name,
          kind: stage.kind,
          probability: stage.probability,
        })),
      },
    });
    return row!.id;
  });
  return getPipeline(ctx.db, id, true);
}

/** `PATCH /pipelines/{id}` (administrators): name, description, active flag, order. */
export async function updatePipeline(
  ctx: ServiceContext,
  id: string,
  patch: PipelinePatch,
): Promise<Pipeline> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const current = await lockPipeline(tx, id);
    const values = {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: cleanText(patch.description) ?? null } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(patch.displayOrder !== undefined ? { displayOrder: patch.displayOrder } : {}),
    };
    const changes = diff(current as unknown as Record<string, unknown>, values);
    if (Object.keys(changes).length === 0) return;
    await tx
      .update(pipelines)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(pipelines.id, id));
    await audit(tx, ctx, { action: "update", entityType: "pipeline", entityId: id, changes });
  });
  return getPipeline(ctx.db, id, true);
}

/** `PUT /pipelines/order` (administrators): every pipeline id in the new order. */
export async function reorderPipelines(ctx: ServiceContext, input: Order): Promise<{ items: Pipeline[] }> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('pipelines:order'))`);
    const rows = await tx.select({ id: pipelines.id, displayOrder: pipelines.displayOrder }).from(pipelines);
    assertSameIds(
      rows.map((row) => row.id),
      input.ids,
      "pipelines",
    );
    const before = [...rows].sort((a, b) => a.displayOrder - b.displayOrder).map((row) => row.id);
    for (const [index, pipelineId] of input.ids.entries()) {
      await tx.update(pipelines).set({ displayOrder: index }).where(eq(pipelines.id, pipelineId));
    }
    await audit(tx, ctx, {
      action: "update",
      entityType: "pipeline",
      changes: { order: [before, input.ids] },
    });
  });
  return listPipelines(ctx);
}

/**
 * `DELETE /pipelines/{id}` (administrators): only a pipeline without deals.
 * Deleted deals still belong to it (they can be restored), so they count too.
 */
export async function deletePipeline(ctx: ServiceContext, id: string): Promise<void> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const current = await lockPipeline(tx, id);
    const [counts] = await tx
      .select({
        active: sql<number>`count(*) filter (where ${deals.deletedAt} is null)::int`,
        deleted: sql<number>`count(*) filter (where ${deals.deletedAt} is not null)::int`,
      })
      .from(deals)
      .where(eq(deals.pipelineId, id));
    const active = Number(counts?.active ?? 0);
    if (active > 0) {
      throw conflict(
        `This pipeline has ${active} ${active === 1 ? "deal" : "deals"}. Deactivate it instead of deleting it.`,
      );
    }
    if (Number(counts?.deleted ?? 0) > 0) {
      throw conflict(
        "This pipeline still has deleted deals that can be restored. Deactivate it instead of deleting it.",
      );
    }
    await tx.delete(pipelines).where(eq(pipelines.id, id));
    await audit(tx, ctx, {
      action: "delete",
      entityType: "pipeline",
      entityId: id,
      changes: { name: current.name },
    });
  });
}

function assertSameIds(existing: string[], submitted: string[], field: string) {
  const known = new Set(existing);
  const unique = new Set(submitted);
  if (
    unique.size !== submitted.length ||
    unique.size !== known.size ||
    submitted.some((id) => !known.has(id))
  ) {
    throw validationError(
      { ids: [`Send every ${field} id exactly once`] },
      `Send every ${field} id exactly once`,
    );
  }
}

// ── Stages ───────────────────────────────────────────────────────────────

/** `POST /pipelines/{id}/stages` (administrators): a stage at the end of the pipeline. */
export async function createStage(
  ctx: ServiceContext,
  pipelineId: string,
  input: StageInput,
): Promise<Pipeline> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    await lockPipeline(tx, pipelineId);
    const [last] = await tx
      .select({ max: sql<number | null>`max(${pipelineStages.displayOrder})` })
      .from(pipelineStages)
      .where(eq(pipelineStages.pipelineId, pipelineId));
    const [row] = await tx
      .insert(pipelineStages)
      .values({
        pipelineId,
        displayOrder: last?.max === null || last?.max === undefined ? 0 : Number(last.max) + 1,
        ...stageValues(input),
        name: input.name.trim(),
      })
      .returning();
    await audit(tx, ctx, {
      action: "create",
      entityType: "pipeline_stage",
      entityId: row!.id,
      changes: {
        pipelineId,
        name: row!.name,
        kind: row!.kind,
        probability: row!.probability,
        color: row!.color,
      },
    });
    await touchPipeline(tx, pipelineId);
  });
  return getPipeline(ctx.db, pipelineId, true);
}

async function touchPipeline(db: DbOrTx, pipelineId: string) {
  await db.update(pipelines).set({ updatedAt: new Date() }).where(eq(pipelines.id, pipelineId));
}

async function otherOpenStages(db: DbOrTx, pipelineId: string, exceptId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(pipelineStages)
    .where(
      and(
        eq(pipelineStages.pipelineId, pipelineId),
        eq(pipelineStages.kind, "open"),
        sql`${pipelineStages.id} <> ${exceptId}::uuid`,
      ),
    );
  return Number(row?.count ?? 0);
}

async function activeDealsIn(db: DbOrTx, stageId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(deals)
    .where(and(eq(deals.stageId, stageId), isNull(deals.deletedAt)));
  return Number(row?.count ?? 0);
}

const dealsPhrase = (count: number) => `${count} ${count === 1 ? "active deal" : "active deals"}`;

/**
 * `PATCH /stages/{id}` (administrators): name, probability, color, kind.
 * The last open stage stays open; a stage with active deals keeps its kind
 * (their close dates depend on it).
 */
export async function updateStage(ctx: ServiceContext, id: string, patch: StagePatch): Promise<Pipeline> {
  requireAdmin(ctx);
  const stage = await loadStageRow(ctx.db, id);
  await ctx.db.transaction(async (tx) => {
    await lockPipeline(tx, stage.pipelineId);
    const current = await loadStageRow(tx, id);
    const values = stageValues(patch);
    const changes = diff(current as unknown as Record<string, unknown>, values);
    if (Object.keys(changes).length === 0) return;
    if (changes.kind) {
      if (current.kind === "open" && (await otherOpenStages(tx, current.pipelineId, id)) === 0) {
        throw needsOpenStage();
      }
      const count = await activeDealsIn(tx, id);
      if (count > 0) {
        throw conflict(
          `This stage has ${dealsPhrase(count)}. Move them to another stage before changing its kind.`,
        );
      }
    }
    await tx.update(pipelineStages).set(values).where(eq(pipelineStages.id, id));
    await audit(tx, ctx, {
      action: "update",
      entityType: "pipeline_stage",
      entityId: id,
      changes: { ...changes, pipelineId: current.pipelineId },
    });
    await touchPipeline(tx, current.pipelineId);
  });
  return getPipeline(ctx.db, stage.pipelineId, true);
}

/**
 * `DELETE /stages/{id}` (administrators): only a stage without active
 * deals, and never the pipeline's last open stage. Deleted deals in the
 * stage move to the pipeline's first open stage, so they can be restored.
 */
export async function deleteStage(ctx: ServiceContext, id: string): Promise<Pipeline> {
  requireAdmin(ctx);
  const stage = await loadStageRow(ctx.db, id);
  await ctx.db.transaction(async (tx) => {
    await lockPipeline(tx, stage.pipelineId);
    const current = await loadStageRow(tx, id);
    const count = await activeDealsIn(tx, id);
    if (count > 0) {
      throw conflict(`This stage has ${dealsPhrase(count)}. Move them to another stage first.`);
    }
    if (current.kind === "open" && (await otherOpenStages(tx, current.pipelineId, id)) === 0) {
      throw needsOpenStage();
    }
    const [fallback] = await tx
      .select({ id: pipelineStages.id })
      .from(pipelineStages)
      .where(
        and(
          eq(pipelineStages.pipelineId, current.pipelineId),
          eq(pipelineStages.kind, "open"),
          sql`${pipelineStages.id} <> ${id}::uuid`,
        ),
      )
      .orderBy(asc(pipelineStages.displayOrder), asc(pipelineStages.id))
      .limit(1);
    // Deleted deals move to an open stage, where a deal has no close date.
    await tx
      .update(deals)
      .set({ stageId: fallback!.id, closedAt: null })
      .where(and(eq(deals.stageId, id), isNotNull(deals.deletedAt)));
    await tx.delete(pipelineStages).where(eq(pipelineStages.id, id));
    await audit(tx, ctx, {
      action: "delete",
      entityType: "pipeline_stage",
      entityId: id,
      changes: { pipelineId: current.pipelineId, name: current.name, kind: current.kind },
    });
    await touchPipeline(tx, current.pipelineId);
  });
  return getPipeline(ctx.db, stage.pipelineId, true);
}

/** `PUT /pipelines/{id}/stages/order` (administrators): every stage id of the pipeline in the new order. */
export async function reorderStages(
  ctx: ServiceContext,
  pipelineId: string,
  input: Order,
): Promise<Pipeline> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    await lockPipeline(tx, pipelineId);
    const rows = await loadStages(tx, [pipelineId]);
    assertSameIds(
      rows.map((row) => row.id),
      input.ids,
      "stage",
    );
    for (const [index, stageId] of input.ids.entries()) {
      await tx.update(pipelineStages).set({ displayOrder: index }).where(eq(pipelineStages.id, stageId));
    }
    await audit(tx, ctx, {
      action: "update",
      entityType: "pipeline",
      entityId: pipelineId,
      changes: {
        stageOrder: [rows.map((row) => row.id), input.ids],
      },
    });
    await touchPipeline(tx, pipelineId);
  });
  return getPipeline(ctx.db, pipelineId, true);
}
