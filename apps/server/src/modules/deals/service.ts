import { grantCreatorAccess } from "../../access/records";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type {
  Deal,
  DealContactInput,
  DealContactPatch,
  DealCreate,
  DealMove,
  DealPatch,
  StageHistoryEntry,
} from "@crm/shared/api/deals";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import { OPTION_COLORS, type OptionColor } from "@crm/shared/custom-fields";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import {
  dealContacts,
  dealStageHistory,
  deals,
  pipelineStages,
  pipelines,
  teams,
  users,
} from "../../db/schema";
import {
  actorOf,
  createdByColumns,
  systemPrincipal,
  updatedByColumns,
  type Principal,
} from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { getSettings } from "../../core/settings";
import { refreshSearchText } from "../../core/search-text";
import { assertFieldsWritable } from "../../access/fields";
import { filterAccessible, loadGrants, requireAccess } from "../../access/records";
import { levelFor, roleAllows } from "../../access/rule";
import { AppError, conflict, forbidden, notFound, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { lockDefinitionsShared } from "../../records/locks";
import { isValidTimeZone, readableBy } from "../../records/sql";
import { ensureTags } from "../../records/tags";
import { notifyOwnerChange } from "../notifications/notify";
import type { PipelineRow, StageRow } from "./pipelines";

/**
 * Deals: create, read, change, move between stages, delete and restore, bulk
 * actions and contact links. Every write runs in one transaction with its
 * audit entry, timeline entry and webhook events.
 */

export type DealRow = typeof deals.$inferSelect;
type DealValues = Partial<typeof deals.$inferInsert>;

const WRITE_SCOPE = "deals:write" as const;
const READ_SCOPE = "deals:read" as const;

const color = (value: string): OptionColor =>
  (OPTION_COLORS as readonly string[]).includes(value) ? (value as OptionColor) : "gray";

function actor(kind: string, id: string | null, label: string | null): Actor {
  return {
    kind: (ACTOR_KINDS as readonly string[]).includes(kind) ? (kind as ActorKind) : "unknown",
    id,
    label,
  };
}

const amountOf = (value: string | null): number | null => (value === null ? null : Number(value));

// ── Representation ───────────────────────────────────────────────────────

async function principalRef(db: DbOrTx, kind: "user" | "team", id: string | null) {
  if (!id) return null;
  const table = kind === "user" ? users : teams;
  const [row] = await db.select({ id: table.id, label: table.name }).from(table).where(eq(table.id, id));
  return row ?? null;
}

async function stageWithPipeline(db: DbOrTx, stageId: string) {
  const [row] = await db
    .select({ stage: pipelineStages, pipeline: pipelines })
    .from(pipelineStages)
    .innerJoin(pipelines, eq(pipelines.id, pipelineStages.pipelineId))
    .where(eq(pipelineStages.id, stageId));
  if (!row) throw notFound("This stage no longer exists");
  return row;
}

type ContactLinkRow = { link_id: string; contact_id: string; contact_name: string; role: string | null };

/** Contacts of a deal the principal can read, in the order they were added. */
async function contactLinks(db: DbOrTx, principal: Principal, dealId: string) {
  const result = await db.execute<ContactLinkRow>(sql`
    select l.id as link_id, r.id as contact_id, l.role,
      coalesce(nullif(trim(concat_ws(' ', r.first_name, r.last_name)), ''), r.email, '') as contact_name
    from deal_contacts l join contacts r on r.id = l.contact_id
    where l.deal_id = ${dealId}::uuid and r.deleted_at is null and ${readableBy({ principal }, "contact")}
    order by l.created_at, r.id`);
  return result.rows.map((row) => ({
    linkId: row.link_id,
    contact: { id: row.contact_id, label: row.contact_name },
    role: row.role,
  }));
}

async function organizationRef(db: DbOrTx, principal: Principal, organizationId: string | null) {
  if (!organizationId) return null;
  const result = await db.execute<{ id: string; label: string }>(sql`
    select r.id, r.name as label from organizations r
    where r.id = ${organizationId}::uuid and r.deleted_at is null and ${readableBy({ principal }, "organization")}`);
  return result.rows[0] ?? null;
}

/** The API representation of a deal for a principal holding `access`. */
export async function presentDeal(
  db: DbOrTx,
  principal: Principal,
  row: DealRow,
  access: AccessLevel,
): Promise<Deal> {
  const { stage, pipeline } = await stageWithPipeline(db, row.stageId);
  const amount = amountOf(row.amount);
  return {
    id: row.id,
    version: row.version,
    access,
    owner: await principalRef(db, "user", row.ownerId),
    team: await principalRef(db, "team", row.teamId),
    tags: row.tags,
    customFields: row.customFields,
    createdBy: actor(row.createdByKind, row.createdById, row.createdByLabel),
    updatedBy: actor(row.updatedByKind, row.updatedById, row.updatedByLabel),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    title: row.title,
    description: row.description,
    amount,
    currency: row.currency,
    probability: row.probability,
    weightedAmount: amount === null ? null : Math.round(amount * (row.probability ?? 0)) / 100,
    expectedCloseDate: row.expectedCloseDate,
    closedAt: row.closedAt,
    pipelineId: row.pipelineId,
    pipeline: { id: pipeline.id, label: pipeline.name },
    stageId: row.stageId,
    stage: {
      id: stage.id,
      name: stage.name,
      kind: stage.kind,
      color: color(stage.color),
      probability: stage.probability,
    },
    stageChangedAt: row.stageChangedAt.toISOString(),
    organizationId: row.organizationId,
    organization: await organizationRef(db, principal, row.organizationId),
    contacts: await contactLinks(db, principal, row.id),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

/** The representation webhooks carry: everything, as the system sees it. */
export async function eventRepresentation(db: DbOrTx, row: DealRow): Promise<Deal> {
  return presentDeal(db, systemPrincipal(), row, "manage");
}

export async function loadDealRow(
  db: DbOrTx,
  id: string,
  options: { includeDeleted?: boolean; forUpdate?: boolean } = {},
): Promise<DealRow> {
  const query = db
    .select()
    .from(deals)
    .where(and(eq(deals.id, id), options.includeDeleted ? undefined : isNull(deals.deletedAt)));
  const [row] = options.forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row;
}

/** The access level on a deal, deleted ones included (for restore and administrators). */
async function levelOnAnyDeal(db: DbOrTx, principal: Principal, row: DealRow): Promise<AccessLevel | null> {
  return levelFor(principal, {
    ownerId: row.ownerId,
    teamId: row.teamId,
    grants: await loadGrants(db, "deal", row.id),
  });
}

/** `GET /deals/{id}`. Administrators can also read deleted deals. */
export async function getDeal(ctx: ServiceContext, id: string): Promise<Deal> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadDealRow(ctx.db, id, { includeDeleted: ctx.principal.role === "admin" });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "deal", id, "read");
  return presentDeal(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

function requireWriter(ctx: ServiceContext) {
  requireScope(ctx, WRITE_SCOPE);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
}

const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

const isEmptyValue = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Core values present in the input, normalized. Placement fields are handled by the move logic. */
function coreValues(input: DealCreate | DealPatch): DealValues {
  const values: DealValues = {};
  if (input.title !== undefined) values.title = input.title.trim();
  const description = cleanText(input.description);
  if (description !== undefined) values.description = description;
  if (input.amount !== undefined) values.amount = input.amount === null ? null : input.amount.toFixed(2);
  if (input.currency !== undefined) values.currency = input.currency.trim().toUpperCase();
  if (input.probability !== undefined) values.probability = input.probability;
  if (input.expectedCloseDate !== undefined) values.expectedCloseDate = input.expectedCloseDate;
  if (input.closedAt !== undefined) values.closedAt = input.closedAt;
  if (input.organizationId !== undefined) values.organizationId = input.organizationId;
  if (input.ownerId !== undefined) values.ownerId = input.ownerId;
  if (input.teamId !== undefined) values.teamId = input.teamId;
  return values;
}

async function assertOwnerAndTeam(
  db: DbOrTx,
  ownerId: string | null | undefined,
  teamId: string | null | undefined,
) {
  const fields: Record<string, string[]> = {};
  if (ownerId) {
    const [owner] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, ownerId), eq(users.isActive, true)));
    if (!owner) fields.ownerId = ["Choose an active user"];
  }
  if (teamId) {
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, teamId), isNull(teams.archivedAt)));
    if (!team) fields.teamId = ["Choose a team that is not archived"];
  }
  if (Object.keys(fields).length > 0) throw validationError(fields);
}

async function requireReadable(
  ctx: ServiceContext,
  db: DbOrTx,
  type: "organization" | "contact",
  id: string,
  field: string,
) {
  try {
    await requireAccess(ctx, type, id, "read", db);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw validationError({
      [field]: [`Choose ${type === "contact" ? "a contact" : "an organization"} you can see`],
    });
  }
}

/** Today in the organization's time zone (YYYY-MM-DD). */
export async function today(db: DbOrTx): Promise<string> {
  const { defaultTimeZone } = await getSettings(db);
  const timeZone = isValidTimeZone(defaultTimeZone) ? defaultTimeZone : "UTC";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Audit and webhook snapshot of the stored fields. */
function snapshot(row: DealRow): Record<string, unknown> {
  const { searchText: _searchText, position: _position, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => !isEmptyValue(value)));
}

function staleVersion() {
  return conflict("This deal was changed by someone else. Reload it and try again.");
}

// ── Placement: pipeline, stage and board position ────────────────────────

export type Placement = { pipeline: PipelineRow; stage: StageRow };

/**
 * The stage a deal goes to, checked: the stage belongs to the pipeline, and
 * an inactive pipeline takes no deals from elsewhere (422).
 */
async function resolvePlacement(
  db: DbOrTx,
  pipelineId: string,
  stageId: string,
  currentPipelineId: string | null,
): Promise<Placement> {
  const [row] = await db
    .select({ stage: pipelineStages, pipeline: pipelines })
    .from(pipelineStages)
    .innerJoin(pipelines, eq(pipelines.id, pipelineStages.pipelineId))
    .where(eq(pipelineStages.id, stageId));
  if (!row)
    throw validationError({ stageId: ["Choose a stage of the pipeline"] }, "This stage doesn't exist");
  if (row.pipeline.id !== pipelineId) {
    const [pipeline] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(eq(pipelines.id, pipelineId));
    if (!pipeline)
      throw validationError({ pipelineId: ["Choose a pipeline"] }, "This pipeline doesn't exist");
    throw validationError(
      { stageId: ["This stage belongs to another pipeline"] },
      "This stage belongs to another pipeline",
    );
  }
  if (!row.pipeline.isActive && row.pipeline.id !== currentPipelineId) {
    throw validationError(
      { pipelineId: ["This pipeline is inactive and takes no new deals"] },
      "This pipeline is inactive and takes no new deals",
    );
  }
  return row;
}

/** Serializes board positions within one stage. */
async function lockStagePositions(db: DbOrTx, stageId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`deal-board:${stageId}`}))`);
}

/** Renumbers the active deals of a stage 1, 2, 3, … in their board order. */
async function renumber(db: DbOrTx, stageId: string) {
  await db.execute(sql`
    update deals set position = ordered.rank
    from (
      select id, row_number() over (order by position, updated_at desc, id) as rank
      from deals where stage_id = ${stageId}::uuid and deleted_at is null
    ) ordered
    where deals.id = ordered.id`);
}

/**
 * The board position for a deal entering or moving within a stage: after
 * `afterId` when it is a deal of the stage, otherwise first.
 */
export async function positionIn(
  db: DbOrTx,
  stageId: string,
  dealId: string | null,
  afterId: string | null | undefined,
): Promise<number> {
  await lockStagePositions(db, stageId);
  const others = and(
    eq(deals.stageId, stageId),
    isNull(deals.deletedAt),
    dealId ? sql`${deals.id} <> ${dealId}::uuid` : undefined,
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const [after] =
      afterId && afterId !== dealId
        ? await db
            .select({ position: deals.position })
            .from(deals)
            .where(and(others, eq(deals.id, afterId)))
        : [];
    if (!after) {
      const [first] = await db
        .select({ min: sql<number | null>`min(${deals.position})` })
        .from(deals)
        .where(others);
      return first?.min === null || first?.min === undefined ? 0 : Number(first.min) - 1;
    }
    const [next] = await db
      .select({ min: sql<number | null>`min(${deals.position})` })
      .from(deals)
      .where(and(others, sql`${deals.position} > ${after.position}`));
    if (next?.min === null || next?.min === undefined) return after.position + 1;
    const middle = (after.position + Number(next.min)) / 2;
    if (middle > after.position && middle < Number(next.min)) return middle;
    await renumber(db, stageId);
  }
  return 0;
}

type MoveResult = {
  values: DealValues;
  from: { stage: StageRow; pipeline: PipelineRow };
  to: Placement;
};

/**
 * What moving to `to` changes: stage, pipeline, stage date, close date
 * (today for won and lost stages, none for open ones) and the probability
 * when it still was the old stage's default.
 */
async function moveValues(
  db: DbOrTx,
  current: DealRow,
  to: Placement,
  explicit: { probability?: number | null; closedAt?: string | null },
): Promise<MoveResult> {
  const from = await stageWithPipeline(db, current.stageId);
  const values: DealValues = {
    stageId: to.stage.id,
    pipelineId: to.pipeline.id,
    stageChangedAt: new Date(),
  };
  if (to.stage.kind === "open") values.closedAt = null;
  else if (explicit.closedAt !== undefined && explicit.closedAt !== null) values.closedAt = explicit.closedAt;
  else if (from.stage.kind !== to.stage.kind || current.closedAt === null) values.closedAt = await today(db);
  if (explicit.probability !== undefined) values.probability = explicit.probability;
  else if (current.probability === from.stage.probability) values.probability = to.stage.probability;
  return { values, from, to };
}

function stageLabel(stage: StageRow, pipeline: PipelineRow, withPipeline: boolean) {
  return withPipeline ? `${pipeline.name} › ${stage.name}` : stage.name;
}

/** History row, timeline entry and webhook of a stage change (after the row was written). */
async function recordMove(tx: DbOrTx, ctx: ServiceContext, row: DealRow, move: MoveResult) {
  const actorNow = actorOf(ctx.principal);
  await tx.insert(dealStageHistory).values({
    dealId: row.id,
    fromStageId: move.from.stage.id,
    toStageId: move.to.stage.id,
    fromStageName: move.from.stage.name,
    toStageName: move.to.stage.name,
    actorKind: actorNow.kind,
    actorId: actorNow.id,
    actorLabel: actorNow.label,
  });
  const crossesPipelines = move.from.pipeline.id !== move.to.pipeline.id;
  await addActivity(tx, {
    entityType: "deal",
    entityId: row.id,
    type: "stage_change",
    title: `${stageLabel(move.from.stage, move.from.pipeline, crossesPipelines)} → ${stageLabel(move.to.stage, move.to.pipeline, crossesPipelines)}`,
    metadata: {
      fromStageId: move.from.stage.id,
      toStageId: move.to.stage.id,
      ...(crossesPipelines
        ? { fromPipelineId: move.from.pipeline.id, toPipelineId: move.to.pipeline.id }
        : {}),
    },
    actor: actorNow,
  });
  await emitEvent(tx, "deal.stage_changed", {
    ...(await eventRepresentation(tx, row)),
    previousStage: {
      id: move.from.stage.id,
      name: move.from.stage.name,
      kind: move.from.stage.kind,
      pipelineId: move.from.pipeline.id,
    },
  });
}

// ── Create ───────────────────────────────────────────────────────────────

/** `POST /deals`. */
export async function createDeal(ctx: ServiceContext, input: DealCreate): Promise<Deal> {
  requireWriter(ctx);
  const values = coreValues(input);
  if (values.ownerId === undefined && ctx.principal.kind === "user") values.ownerId = ctx.principal.id;
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    await lockDefinitionsShared(tx, "deal");
    const definitions = await loadCustomDefinitions(tx, "deal");
    const custom = applyCustomValues(definitions, input.customFields, {}, "create");
    const links = uniqueContacts(input.contacts ?? []);
    const written = [
      "pipelineId",
      "stageId",
      ...Object.keys(values).filter(
        (key) =>
          !isEmptyValue(values[key as keyof DealValues]) &&
          !(key === "ownerId" && input.ownerId === undefined),
      ),
      ...(input.tags?.length ? ["tags"] : []),
      ...(links.length ? ["contactIds"] : []),
      ...custom.changed,
    ];
    await assertFieldsWritable(tx, ctx.principal, "deal", written);
    const placement = await resolvePlacement(tx, input.pipelineId, input.stageId, null);
    const closed = placement.stage.kind !== "open";
    if (!closed && values.closedAt) {
      throw validationError({ closedAt: ["Only won or lost deals have a close date"] });
    }
    await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    if (values.organizationId)
      await requireReadable(ctx, tx, "organization", values.organizationId, "organizationId");
    for (const link of links) await requireReadable(ctx, tx, "contact", link.contactId, "contacts");
    const [created] = await tx
      .insert(deals)
      .values({
        ...values,
        title: values.title!,
        currency: values.currency ?? (await getSettings(tx)).defaultCurrency,
        probability: input.probability !== undefined ? input.probability : placement.stage.probability,
        closedAt: closed ? (values.closedAt ?? (await today(tx))) : null,
        pipelineId: placement.pipeline.id,
        stageId: placement.stage.id,
        position: await positionIn(tx, placement.stage.id, null, null),
        tags: await ensureTags(tx, input.tags ?? []),
        customFields: custom.values,
        ...createdByColumns(actorNow),
      })
      .returning();
    if (links.length > 0) {
      await tx.insert(dealContacts).values(
        links.map((link) => ({
          dealId: created!.id,
          contactId: link.contactId,
          role: cleanText(link.role) ?? null,
        })),
      );
    }
    await tx.insert(dealStageHistory).values({
      dealId: created!.id,
      fromStageId: null,
      toStageId: placement.stage.id,
      toStageName: placement.stage.name,
      actorKind: actorNow.kind,
      actorId: actorNow.id,
      actorLabel: actorNow.label,
    });
    await refreshSearchText(tx, "deal", [created!.id]);
    await grantCreatorAccess(tx, ctx, "deal", created!.id);
    await addActivity(tx, {
      entityType: "deal",
      entityId: created!.id,
      type: "system",
      title: "Deal created",
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "create",
      entityType: "deal",
      entityId: created!.id,
      changes: {
        ...snapshot(created!),
        ...(links.length ? { contactIds: links.map((link) => link.contactId) } : {}),
      },
    });
    await notifyOwnerChange(tx, ctx, {
      entityType: "deal",
      entityId: created!.id,
      title: created!.title,
      previousOwnerId: null,
      newOwnerId: created!.ownerId,
    });
    await emitEvent(tx, "deal.created", await eventRepresentation(tx, created!));
    return created!;
  });
  const level = await levelOnAnyDeal(ctx.db, ctx.principal, row);
  return presentDeal(ctx.db, ctx.principal, row, level ?? "read");
}

function uniqueContacts(links: DealContactInput[]): DealContactInput[] {
  return links.filter(
    (link, index) => links.findIndex((other) => other.contactId === link.contactId) === index,
  );
}

// ── Update and move ──────────────────────────────────────────────────────

/**
 * `PATCH /deals/{id}`: changes the fields present in the patch. A new
 * `stageId` moves the deal (stage history, timeline, close date and
 * probability as with `POST /deals/{id}/move`).
 */
export async function updateDeal(ctx: ServiceContext, id: string, patch: DealPatch): Promise<Deal> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "deal", id, "write", tx);
    await lockDefinitionsShared(tx, "deal");
    const current = await loadDealRow(tx, id, { forUpdate: true });
    if (patch.version !== undefined && patch.version !== current.version) throw staleVersion();
    const values = coreValues(patch);
    if (patch.tags !== undefined) values.tags = await ensureTags(tx, patch.tags);
    const definitions = await loadCustomDefinitions(tx, "deal");
    const custom = applyCustomValues(definitions, patch.customFields, current.customFields, "update");

    const pipelineId = patch.pipelineId ?? current.pipelineId;
    const stageId = patch.stageId ?? current.stageId;
    if (pipelineId !== current.pipelineId && patch.stageId === undefined) {
      throw validationError({ stageId: ["Choose a stage of the new pipeline"] });
    }
    let move: MoveResult | null = null;
    if (stageId !== current.stageId || pipelineId !== current.pipelineId) {
      const placement = await resolvePlacement(tx, pipelineId, stageId, current.pipelineId);
      move = await moveValues(tx, current, placement, {
        probability: patch.probability,
        closedAt: patch.closedAt,
      });
    }

    const requested = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
    const checked = [...Object.keys(requested), ...custom.changed];
    if (move) {
      checked.push("stageId");
      if (move.to.pipeline.id !== current.pipelineId) checked.push("pipelineId");
      Object.assign(values, move.values);
    }
    const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
    delete changes.stageChangedAt;
    for (const fieldKey of custom.changed) {
      const key = customKeyOf(fieldKey)!;
      changes[fieldKey] = [current.customFields[key] ?? null, custom.values[key] ?? null];
    }
    if (custom.changed.length > 0) values.customFields = custom.values;
    if (Object.keys(changes).length === 0) return current;
    if ((changes.ownerId || changes.teamId) && !levelAtLeast(level, "manage")) {
      throw forbidden("Only people who manage this deal can change its owner or team");
    }
    await assertFieldsWritable(tx, ctx.principal, "deal", [...new Set(checked)]);
    const finalKind = move ? move.to.stage.kind : (await stageWithPipeline(tx, current.stageId)).stage.kind;
    const finalClosedAt = values.closedAt !== undefined ? values.closedAt : current.closedAt;
    if (finalKind === "open" && (finalClosedAt || patch.closedAt)) {
      throw validationError({ closedAt: ["Only won or lost deals have a close date"] });
    }
    if (finalKind !== "open" && changes.closedAt && !finalClosedAt) {
      throw validationError({ closedAt: ["Won and lost deals need a close date"] });
    }
    if (changes.ownerId || changes.teamId) await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    if (changes.organizationId && values.organizationId) {
      await requireReadable(ctx, tx, "organization", values.organizationId, "organizationId");
    }
    if (move) values.position = await positionIn(tx, move.to.stage.id, id, null);
    const [updated] = await tx
      .update(deals)
      .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
      .where(eq(deals.id, id))
      .returning();
    await refreshSearchText(tx, "deal", [id]);
    await audit(tx, ctx, { action: "update", entityType: "deal", entityId: id, changes });
    await notifyOwnerChange(tx, ctx, {
      entityType: "deal",
      entityId: id,
      title: updated!.title,
      previousOwnerId: current.ownerId,
      newOwnerId: updated!.ownerId,
    });
    await emitEvent(tx, "deal.updated", await eventRepresentation(tx, updated!));
    if (move) await recordMove(tx, ctx, updated!, move);
    return updated!;
  });
  const after = await levelOnAnyDeal(ctx.db, ctx.principal, row);
  return presentDeal(ctx.db, ctx.principal, row, after ?? "read");
}

/**
 * `POST /deals/{id}/move`: to another stage of the deal's pipeline, or with
 * `pipelineId` to a stage of another pipeline. `afterId` sets the card's
 * board position; moving within the same stage only reorders.
 */
export async function moveDeal(ctx: ServiceContext, id: string, input: DealMove): Promise<Deal> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const { row, level } = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "deal", id, "write", tx);
    const current = await loadDealRow(tx, id, { forUpdate: true });
    if (input.version !== undefined && input.version !== current.version) throw staleVersion();
    const pipelineId = input.pipelineId ?? current.pipelineId;
    const placement = await resolvePlacement(tx, pipelineId, input.stageId, current.pipelineId);
    if (placement.stage.id === current.stageId) {
      if (input.afterId === undefined) return { row: current, level };
      const position = await positionIn(tx, current.stageId, id, input.afterId);
      const [reordered] = await tx.update(deals).set({ position }).where(eq(deals.id, id)).returning();
      return { row: reordered!, level };
    }
    await assertFieldsWritable(tx, ctx.principal, "deal", [
      "stageId",
      ...(placement.pipeline.id !== current.pipelineId ? ["pipelineId"] : []),
    ]);
    const move = await moveValues(tx, current, placement, {});
    const values: DealValues = {
      ...move.values,
      position: await positionIn(tx, placement.stage.id, id, input.afterId),
    };
    const changes = diff(
      current as unknown as Record<string, unknown>,
      move.values as Record<string, unknown>,
    );
    delete changes.stageChangedAt;
    const [updated] = await tx
      .update(deals)
      .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
      .where(eq(deals.id, id))
      .returning();
    await audit(tx, ctx, { action: "update", entityType: "deal", entityId: id, changes });
    await emitEvent(tx, "deal.updated", await eventRepresentation(tx, updated!));
    await recordMove(tx, ctx, updated!, move);
    return { row: updated!, level };
  });
  return presentDeal(ctx.db, ctx.principal, row, level);
}

// ── Delete and restore ───────────────────────────────────────────────────

async function softDelete(tx: DbOrTx, ctx: ServiceContext, id: string): Promise<DealRow> {
  const [row] = await tx
    .update(deals)
    .set({
      deletedAt: new Date(),
      version: sql`${deals.version} + 1`,
      ...updatedByColumns(actorOf(ctx.principal)),
    })
    .where(and(eq(deals.id, id), isNull(deals.deletedAt)))
    .returning();
  if (!row) throw notFound();
  await audit(tx, ctx, { action: "delete", entityType: "deal", entityId: id });
  await emitEvent(tx, "deal.deleted", await eventRepresentation(tx, row));
  return row;
}

/** `DELETE /deals/{id}`: soft delete (manage access). */
export async function deleteDeal(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "deal", id, "manage", tx);
    await softDelete(tx, ctx, id);
  });
}

/** `POST /deals/{id}/restore`: brings a deleted deal back (manage access on the deleted record). */
export async function restoreDeal(ctx: ServiceContext, id: string): Promise<Deal> {
  requireWriter(ctx);
  const row = await ctx.db.transaction(async (tx) => {
    const current = await loadDealRow(tx, id, { includeDeleted: true, forUpdate: true });
    const level = await levelOnAnyDeal(tx, ctx.principal, current);
    if (!level) throw notFound();
    if (!levelAtLeast(level, "manage")) throw forbidden();
    if (!current.deletedAt) return current;
    const [restored] = await tx
      .update(deals)
      .set({ deletedAt: null, version: current.version + 1, ...updatedByColumns(actorOf(ctx.principal)) })
      .where(eq(deals.id, id))
      .returning();
    await refreshSearchText(tx, "deal", [id]);
    await audit(tx, ctx, { action: "restore", entityType: "deal", entityId: id });
    await emitEvent(tx, "deal.updated", await eventRepresentation(tx, restored!));
    return restored!;
  });
  return presentDeal(ctx.db, ctx.principal, row, "manage");
}

// ── Bulk ─────────────────────────────────────────────────────────────────

/**
 * `POST /deals/bulk`: tags need write access, owner, team and delete need
 * manage access. Deals without that access are skipped.
 */
export async function bulkDeals(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
  requireWriter(ctx);
  const ids = [...new Set(input.ids)];
  const action = input.action;
  const needs: AccessLevel = action.type === "add_tags" || action.type === "remove_tags" ? "write" : "manage";
  const fieldKey =
    action.type === "set_owner"
      ? "ownerId"
      : action.type === "set_team"
        ? "teamId"
        : action.type === "delete"
          ? null
          : "tags";
  if (fieldKey) await assertFieldsWritable(ctx.db, ctx.principal, "deal", [fieldKey]);
  const allowed = await filterAccessible(ctx, "deal", ids, needs);
  const actorNow = actorOf(ctx.principal);
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    if (action.type === "set_owner") await assertOwnerAndTeam(tx, action.ownerId, undefined);
    if (action.type === "set_team") await assertOwnerAndTeam(tx, undefined, action.teamId);
    const tagNames = action.type === "add_tags" ? await ensureTags(tx, action.tags) : [];
    for (const id of ids) {
      if (!allowed.has(id)) continue;
      if (action.type === "delete") {
        await softDelete(tx, ctx, id);
        updated++;
        continue;
      }
      const current = await loadDealRow(tx, id, { forUpdate: true });
      const values: DealValues = {};
      if (action.type === "add_tags") {
        const lower = new Set(current.tags.map((tag) => tag.toLowerCase()));
        values.tags = [...current.tags, ...tagNames.filter((tag) => !lower.has(tag.toLowerCase()))];
      } else if (action.type === "remove_tags") {
        const remove = new Set(action.tags.map((tag) => tag.trim().toLowerCase()));
        values.tags = current.tags.filter((tag) => !remove.has(tag.toLowerCase()));
      } else if (action.type === "set_owner") {
        values.ownerId = action.ownerId;
      } else {
        values.teamId = action.teamId;
      }
      const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
      updated++;
      if (Object.keys(changes).length === 0) continue;
      const [row] = await tx
        .update(deals)
        .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
        .where(eq(deals.id, id))
        .returning();
      await audit(tx, ctx, {
        action: "update",
        entityType: "deal",
        entityId: id,
        changes: { ...changes, bulk: true },
      });
      await notifyOwnerChange(tx, ctx, {
        entityType: "deal",
        entityId: id,
        title: row!.title,
        previousOwnerId: current.ownerId,
        newOwnerId: row!.ownerId,
      });
      await emitEvent(tx, "deal.updated", await eventRepresentation(tx, row!));
    }
  });
  return { updated, skipped: ids.filter((id) => !allowed.has(id)) };
}

// ── Contacts ─────────────────────────────────────────────────────────────

async function contactIdsOf(db: DbOrTx, dealId: string): Promise<string[]> {
  const rows = await db
    .select({ contactId: dealContacts.contactId })
    .from(dealContacts)
    .where(eq(dealContacts.dealId, dealId))
    .orderBy(asc(dealContacts.createdAt), asc(dealContacts.contactId));
  return rows.map((row) => row.contactId);
}

async function linkWrite(
  ctx: ServiceContext,
  dealId: string,
  work: (tx: DbOrTx) => Promise<Record<string, unknown> | null>,
): Promise<Deal> {
  requireWriter(ctx);
  const { row, level } = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "deal", dealId, "write", tx);
    await assertFieldsWritable(tx, ctx.principal, "deal", ["contactIds"]);
    const current = await loadDealRow(tx, dealId, { forUpdate: true });
    const changes = await work(tx);
    if (!changes) return { row: current, level };
    const [row] = await tx
      .update(deals)
      .set({ version: current.version + 1, ...updatedByColumns(actorOf(ctx.principal)) })
      .where(eq(deals.id, dealId))
      .returning();
    await audit(tx, ctx, { action: "update", entityType: "deal", entityId: dealId, changes });
    await emitEvent(tx, "deal.updated", await eventRepresentation(tx, row!));
    return { row: row!, level };
  });
  return presentDeal(ctx.db, ctx.principal, row, level);
}

async function loadLink(db: DbOrTx, dealId: string, linkId: string) {
  const [link] = await db
    .select()
    .from(dealContacts)
    .where(and(eq(dealContacts.id, linkId), eq(dealContacts.dealId, dealId)));
  if (!link) throw notFound("This contact is no longer linked to the deal");
  return link;
}

/** `POST /deals/{id}/contacts`: links a contact the principal can read, with a role. */
export async function addDealContact(
  ctx: ServiceContext,
  dealId: string,
  input: DealContactInput,
): Promise<Deal> {
  return linkWrite(ctx, dealId, async (tx) => {
    await requireReadable(ctx, tx, "contact", input.contactId, "contactId");
    const before = await contactIdsOf(tx, dealId);
    if (before.includes(input.contactId)) throw conflict("This contact is already linked to the deal");
    await tx
      .insert(dealContacts)
      .values({ dealId, contactId: input.contactId, role: cleanText(input.role) ?? null });
    return { contactIds: [before, [...before, input.contactId]] };
  });
}

/** `PATCH /deals/{id}/contacts/{linkId}`: changes the contact's role on the deal. */
export async function updateDealContact(
  ctx: ServiceContext,
  dealId: string,
  linkId: string,
  patch: DealContactPatch,
): Promise<Deal> {
  return linkWrite(ctx, dealId, async (tx) => {
    const link = await loadLink(tx, dealId, linkId);
    if (patch.role === undefined) return null;
    const role = cleanText(patch.role) ?? null;
    if (role === link.role) return null;
    await tx.update(dealContacts).set({ role }).where(eq(dealContacts.id, linkId));
    return { [`contactRoles.${link.contactId}`]: [link.role, role] };
  });
}

/** `DELETE /deals/{id}/contacts/{linkId}`. */
export async function removeDealContact(ctx: ServiceContext, dealId: string, linkId: string): Promise<Deal> {
  return linkWrite(ctx, dealId, async (tx) => {
    const link = await loadLink(tx, dealId, linkId);
    const before = await contactIdsOf(tx, dealId);
    await tx.delete(dealContacts).where(eq(dealContacts.id, linkId));
    return { contactIds: [before, before.filter((contactId) => contactId !== link.contactId)] };
  });
}

// ── Stage history ────────────────────────────────────────────────────────

type HistoryRow = {
  id: string;
  from_id: string | null;
  from_name: string | null;
  from_snapshot: string | null;
  from_kind: "open" | "won" | "lost" | null;
  from_color: string | null;
  from_pipeline_id: string | null;
  from_pipeline_name: string | null;
  to_id: string | null;
  to_name: string | null;
  to_snapshot: string | null;
  to_kind: "open" | "won" | "lost" | null;
  to_color: string | null;
  to_pipeline_id: string | null;
  to_pipeline_name: string | null;
  changed_at: Date | string;
  actor_kind: string;
  actor_id: string | null;
  actor_label: string | null;
  is_first: boolean;
};

/** `GET /deals/{id}/history/stages`: every stage the deal entered, newest first. */
export async function stageHistory(ctx: ServiceContext, id: string): Promise<{ items: StageHistoryEntry[] }> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadDealRow(ctx.db, id, { includeDeleted: ctx.principal.role === "admin" });
  if (!row.deletedAt) await requireAccess(ctx, "deal", id, "read");
  const result = await ctx.db.execute<HistoryRow>(sql`
    select h.id, h.changed_at, h.actor_kind, h.actor_id, h.actor_label,
      h.from_stage_id is null and h.from_stage_name is null as is_first,
      fs.id as from_id, fs.name as from_name, h.from_stage_name as from_snapshot, fs.kind as from_kind,
      fs.color as from_color, fp.id as from_pipeline_id, fp.name as from_pipeline_name,
      ts.id as to_id, ts.name as to_name, h.to_stage_name as to_snapshot, ts.kind as to_kind,
      ts.color as to_color, tp.id as to_pipeline_id, tp.name as to_pipeline_name
    from deal_stage_history h
    left join pipeline_stages fs on fs.id = h.from_stage_id
    left join pipelines fp on fp.id = fs.pipeline_id
    left join pipeline_stages ts on ts.id = h.to_stage_id
    left join pipelines tp on tp.id = ts.pipeline_id
    where h.deal_id = ${id}::uuid
    order by h.changed_at, h.id`);
  const stage = (side: "from" | "to", entry: HistoryRow): StageHistoryEntry["to"] => ({
    id: entry[`${side}_id`],
    name: entry[`${side}_name`] ?? entry[`${side}_snapshot`] ?? "",
    pipelineId: entry[`${side}_pipeline_id`],
    pipelineName: entry[`${side}_pipeline_name`],
    kind: entry[`${side}_kind`],
    color: color(entry[`${side}_color`] ?? "gray"),
  });
  const rows = result.rows;
  const items = rows.map((entry, index): StageHistoryEntry => {
    const changedAt = new Date(entry.changed_at);
    const next = rows[index + 1];
    return {
      id: entry.id,
      from: entry.is_first ? null : stage("from", entry),
      to: stage("to", entry),
      changedAt: changedAt.toISOString(),
      actor: actor(entry.actor_kind, entry.actor_id, entry.actor_label),
      durationSeconds: next
        ? Math.max(0, Math.round((new Date(next.changed_at).getTime() - changedAt.getTime()) / 1000))
        : null,
    };
  });
  return { items: items.reverse() };
}
