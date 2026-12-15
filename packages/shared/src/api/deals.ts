import { z } from "zod";
import { calendarDaySchema } from "../dates";
import { OPTION_COLORS } from "../custom-fields";
import { ACCESS_LEVELS } from "../roles";
import { actorSchema } from "./common";
import { exportRequestSchema, recordListQuerySchema, recordMetaSchema, refSchema } from "./records";

/**
 * Deals and pipelines: a pipeline is an ordered list of stages; every deal
 * sits in one stage of one pipeline. `won` and `lost` stages close a deal.
 */

export const STAGE_KINDS = ["open", "won", "lost"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

/** Deals per board column page; "Show more" loads the next page. */
export const BOARD_PAGE_SIZE = 25;

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const probabilitySchema = z.number().int().min(0).max(100);
const currencyCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, "Use a three-letter currency code, e.g. EUR");

// ── Pipelines ───────────────────────────────────────────────────────────

export const stageSchema = z
  .object({
    id: z.uuid(),
    pipelineId: z.uuid(),
    name: z.string(),
    displayOrder: z.number().int(),
    /** Default win probability in percent for deals entering the stage. */
    probability: z.number().int().nullable(),
    color: z.enum(OPTION_COLORS),
    kind: z.enum(STAGE_KINDS),
    /** Active deals in the stage (administrators only). */
    dealCount: z.number().int().optional(),
  })
  .meta({ id: "PipelineStage" });
export type Stage = z.infer<typeof stageSchema>;

export const pipelineSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    displayOrder: z.number().int(),
    /** Inactive pipelines keep their deals but take no new ones. */
    isActive: z.boolean(),
    stages: z.array(stageSchema),
    /** Active deals in the pipeline (administrators only). */
    dealCount: z.number().int().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "Pipeline" });
export type Pipeline = z.infer<typeof pipelineSchema>;

export const pipelineListSchema = z.object({ items: z.array(pipelineSchema) });

export const stageInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    probability: probabilitySchema.nullable().optional(),
    color: z.enum(OPTION_COLORS).optional(),
    kind: z.enum(STAGE_KINDS).optional(),
  })
  .meta({ id: "PipelineStageInput" });
export type StageInput = z.infer<typeof stageInputSchema>;

export const stagePatchSchema = stageInputSchema.partial().meta({ id: "PipelineStagePatch" });
export type StagePatch = z.infer<typeof stagePatchSchema>;

/** A new pipeline with its stages in order; at least one stage must be open. */
export const pipelineCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: optionalText(2000),
    isActive: z.boolean().optional(),
    stages: z.array(stageInputSchema).min(1).max(50),
  })
  .meta({ id: "PipelineCreate" });
export type PipelineCreate = z.infer<typeof pipelineCreateSchema>;

export const pipelinePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: optionalText(2000),
    isActive: z.boolean().optional(),
    displayOrder: z.number().int().min(0).max(100_000).optional(),
  })
  .meta({ id: "PipelinePatch" });
export type PipelinePatch = z.infer<typeof pipelinePatchSchema>;

/** Every id of the collection, in the new order. */
export const orderSchema = z.object({ ids: z.array(z.uuid()).min(1).max(200) }).meta({ id: "Order" });
export type Order = z.infer<typeof orderSchema>;

// ── Deals ───────────────────────────────────────────────────────────────

/** A deal's stage as the deal representation shows it. */
export const dealStageSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    kind: z.enum(STAGE_KINDS),
    color: z.enum(OPTION_COLORS),
    probability: z.number().int().nullable(),
  })
  .meta({ id: "DealStage" });
export type DealStage = z.infer<typeof dealStageSchema>;

export const dealContactSchema = z.object({
  linkId: z.uuid(),
  contact: refSchema,
  role: z.string().nullable(),
});
export type DealContact = z.infer<typeof dealContactSchema>;

export const dealSchema = recordMetaSchema
  .extend({
    title: z.string(),
    description: z.string().nullable(),
    amount: z.number().nullable(),
    /** ISO 4217 code of `amount`. */
    currency: z.string(),
    /** Win probability in percent. */
    probability: z.number().int().nullable(),
    /** amount × probability. */
    weightedAmount: z.number().nullable(),
    expectedCloseDate: z.iso.date().nullable(),
    /** Set when the deal entered a won or lost stage. */
    closedAt: z.iso.date().nullable(),
    pipelineId: z.uuid(),
    pipeline: refSchema,
    stageId: z.uuid(),
    stage: dealStageSchema,
    stageChangedAt: z.iso.datetime(),
    organizationId: z.uuid().nullable(),
    /** Null when there is none or the principal can't read it. */
    organization: refSchema.nullable(),
    /** Linked contacts the principal can read. */
    contacts: z.array(dealContactSchema),
    /** Set on deleted deals (only administrators can read them). */
    deletedAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: "Deal" });
export type Deal = z.infer<typeof dealSchema>;

const dealFields = {
  description: optionalText(20_000),
  // numeric(15,2): 13 digits before the point.
  amount: z.number().min(0).max(9_999_999_999_999.99).nullable().optional(),
  /** Default: the organization's currency. */
  currency: currencyCodeSchema.optional(),
  probability: probabilitySchema.nullable().optional(),
  expectedCloseDate: calendarDaySchema.nullable().optional(),
  /** Only won or lost deals have one; moving into such a stage sets it to today. */
  closedAt: calendarDaySchema.nullable().optional(),
  organizationId: z.uuid().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  ownerId: z.uuid().nullable().optional(),
  teamId: z.uuid().nullable().optional(),
};

export const dealContactInputSchema = z
  .object({ contactId: z.uuid(), role: optionalText(200) })
  .meta({ id: "DealContactInput" });
export type DealContactInput = z.infer<typeof dealContactInputSchema>;

export const dealContactPatchSchema = z.object({ role: optionalText(200) }).meta({ id: "DealContactPatch" });
export type DealContactPatch = z.infer<typeof dealContactPatchSchema>;

/** A new deal. Probability defaults to the stage's, currency to the organization's. */
export const dealCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    pipelineId: z.uuid(),
    stageId: z.uuid(),
    ...dealFields,
    contacts: z.array(dealContactInputSchema).max(50).optional(),
  })
  .meta({ id: "DealCreate" });
export type DealCreate = z.infer<typeof dealCreateSchema>;

/**
 * Partial update. Send `version` to detect concurrent edits (409 on
 * mismatch). A changed `stageId` (and `pipelineId`) moves the deal like
 * `POST /deals/{id}/move`.
 */
export const dealPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(500).optional(),
    pipelineId: z.uuid().optional(),
    stageId: z.uuid().optional(),
    ...dealFields,
    version: z.number().int().optional(),
  })
  .meta({ id: "DealPatch" });
export type DealPatch = z.infer<typeof dealPatchSchema>;

/** Moves a deal to a stage of its pipeline, or with `pipelineId` to another pipeline. */
export const dealMoveSchema = z
  .object({
    stageId: z.uuid(),
    pipelineId: z.uuid().optional(),
    version: z.number().int().optional(),
    /** Board order: place the card after this deal of the stage; null or absent places it first. */
    afterId: z.uuid().nullable().optional(),
  })
  .meta({ id: "DealMove" });
export type DealMove = z.infer<typeof dealMoveSchema>;

/** `GET /deals`: the record list parameters, optionally limited to one pipeline. */
export const dealListQuerySchema = recordListQuerySchema.extend({ pipelineId: z.uuid().optional() });
export type DealListQuery = z.infer<typeof dealListQuerySchema>;

export const dealExportRequestSchema = exportRequestSchema.extend({ pipelineId: z.uuid().optional() });
export type DealExportRequest = z.infer<typeof dealExportRequestSchema>;

// ── Board ───────────────────────────────────────────────────────────────

export const moneySchema = z.object({ currency: z.string(), amount: z.number() }).meta({ id: "Money" });
export type Money = z.infer<typeof moneySchema>;

/** What a board card shows. */
export const dealCardSchema = z
  .object({
    id: z.uuid(),
    version: z.number().int(),
    access: z.enum(ACCESS_LEVELS),
    title: z.string(),
    amount: z.number().nullable(),
    currency: z.string(),
    probability: z.number().int().nullable(),
    expectedCloseDate: z.iso.date().nullable(),
    closedAt: z.iso.date().nullable(),
    stageId: z.uuid(),
    stageChangedAt: z.iso.datetime(),
    organization: refSchema.nullable(),
    owner: refSchema.nullable(),
  })
  .meta({ id: "DealCard" });
export type DealCard = z.infer<typeof dealCardSchema>;

export const boardColumnSchema = z
  .object({
    stage: stageSchema,
    /** Matching deals in the stage (all pages). */
    count: z.number().int(),
    /** Sum of amounts per currency. */
    totals: z.array(moneySchema),
    /** Sum of amount × probability per currency. */
    weightedTotals: z.array(moneySchema),
    /** The first page: open stages in board order, won and lost stages most recently changed first. */
    deals: z.array(dealCardSchema),
    /** Pass to `GET /deals/board/stage/{stageId}` for the next page; null on the last page. */
    nextCursor: z.string().nullable(),
  })
  .meta({ id: "DealBoardColumn" });
export type BoardColumn = z.infer<typeof boardColumnSchema>;

export const dealBoardSchema = z
  .object({
    pipeline: pipelineSchema.omit({ stages: true, dealCount: true }),
    columns: z.array(boardColumnSchema),
  })
  .meta({ id: "DealBoard" });
export type DealBoard = z.infer<typeof dealBoardSchema>;

export const dealBoardQuerySchema = z.object({
  pipelineId: z.uuid(),
  q: z.string().trim().max(200).optional(),
  /** JSON FilterState on deal fields. */
  filter: z.string().max(20_000).optional(),
});
export type DealBoardQuery = z.infer<typeof dealBoardQuerySchema>;

export const boardStageQuerySchema = z.object({
  cursor: z.string().min(1).max(500),
  q: z.string().trim().max(200).optional(),
  filter: z.string().max(20_000).optional(),
});
export type BoardStageQuery = z.infer<typeof boardStageQuerySchema>;

export const boardStagePageSchema = z
  .object({ deals: z.array(dealCardSchema), nextCursor: z.string().nullable() })
  .meta({ id: "DealBoardPage" });
export type BoardStagePage = z.infer<typeof boardStagePageSchema>;

// ── Stage history and related deals ─────────────────────────────────────

export const historyStageSchema = z.object({
  /** Null when the stage was deleted. */
  id: z.uuid().nullable(),
  name: z.string(),
  pipelineId: z.uuid().nullable(),
  pipelineName: z.string().nullable(),
  kind: z.enum(STAGE_KINDS).nullable(),
  color: z.enum(OPTION_COLORS),
});
export type HistoryStage = z.infer<typeof historyStageSchema>;

export const stageHistoryEntrySchema = z
  .object({
    id: z.uuid(),
    /** Null for the deal's first stage. */
    from: historyStageSchema.nullable(),
    to: historyStageSchema,
    changedAt: z.iso.datetime(),
    actor: actorSchema,
    /** Time in `to` until the next change; null for the current stage. */
    durationSeconds: z.number().int().nullable(),
  })
  .meta({ id: "DealStageChange" });
export type StageHistoryEntry = z.infer<typeof stageHistoryEntrySchema>;

export const stageHistorySchema = z.object({ items: z.array(stageHistoryEntrySchema) });

export const relatedDealsQuerySchema = z.object({
  contactId: z.uuid().optional(),
  organizationId: z.uuid().optional(),
});
export type RelatedDealsQuery = z.infer<typeof relatedDealsQuerySchema>;

export const relatedDealSchema = z
  .object({
    id: z.uuid(),
    access: z.enum(ACCESS_LEVELS),
    title: z.string(),
    amount: z.number().nullable(),
    currency: z.string(),
    expectedCloseDate: z.iso.date().nullable(),
    closedAt: z.iso.date().nullable(),
    pipeline: refSchema,
    stage: dealStageSchema,
    owner: refSchema.nullable(),
    /** The contact's role on the deal (contact queries only). */
    role: z.string().nullable(),
  })
  .meta({ id: "RelatedDeal" });
export type RelatedDeal = z.infer<typeof relatedDealSchema>;

/** Open deals first, then by expected close date; at most RELATED_DEALS_LIMIT items. */
export const relatedDealsSchema = z.object({ items: z.array(relatedDealSchema), total: z.number().int() });
export type RelatedDeals = z.infer<typeof relatedDealsSchema>;

export const RELATED_DEALS_LIMIT = 100;
