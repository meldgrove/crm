import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  BOARD_PAGE_SIZE,
  type BoardColumn,
  type BoardStagePage,
  type BoardStageQuery,
  type DealBoard,
  type DealBoardQuery,
  type DealCard,
  type Money,
} from "@crm/shared/api/deals";
import type { AccessLevel } from "@crm/shared/roles";
import { deals } from "../../db/schema";
import type { ServiceContext } from "../../core/context";
import { badRequest } from "../../http/errors";
import { accessLevelSql, prepareList } from "../../records/listing";
import { readableBy } from "../../records/sql";
import { dealType } from "../../records/types/deal";
import { getPipeline, loadStageRow } from "./pipelines";

/**
 * The deal board of one pipeline: per stage the count and totals of every
 * matching deal and the first page of cards. Open stages show cards in board
 * order (position, then most recently changed); won and lost stages show the
 * most recently closed first. Search and filters work as in the list.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

type Cursor = { open: true; p: number; u: string; i: string } | { open: false; c: string; i: string };

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string, open: boolean): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (parsed.open === open && typeof parsed.i === "string" && UUID.test(parsed.i)) {
      if (
        open &&
        typeof parsed.p === "number" &&
        Number.isFinite(parsed.p) &&
        typeof parsed.u === "string" &&
        INSTANT.test(parsed.u)
      ) {
        return { open: true, p: parsed.p, u: parsed.u, i: parsed.i };
      }
      if (!open && typeof parsed.c === "string" && INSTANT.test(parsed.c)) {
        return { open: false, c: parsed.c, i: parsed.i };
      }
    }
  } catch {
    // fall through
  }
  throw badRequest("Invalid cursor");
}

/** Microsecond UTC text, so a cursor compares exactly with the stored value. */
const exactTime = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

type CardRow = {
  id: string;
  version: number;
  access: AccessLevel;
  title: string;
  amount: string | null;
  currency: string;
  probability: number | null;
  expected_close_date: string | null;
  closed_at: string | null;
  stage_id: string;
  stage_changed_at: string;
  updated_exact: string;
  changed_exact: string;
  position: number;
  organization: { id: string; label: string } | null;
  owner: { id: string; label: string } | null;
};

function cardColumns(ctx: ServiceContext): SQL {
  return sql`${deals.id} as id, ${deals.version} as version, ${accessLevelSql(ctx.principal, dealType)} as access,
    ${deals.title} as title, ${deals.amount}::text as amount, ${deals.currency} as currency,
    ${deals.probability} as probability, ${deals.expectedCloseDate}::text as expected_close_date,
    ${deals.closedAt}::text as closed_at, ${deals.stageId} as stage_id,
    to_char(${deals.stageChangedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as stage_changed_at,
    ${exactTime(sql`${deals.updatedAt}`)} as updated_exact, ${exactTime(sql`${deals.stageChangedAt}`)} as changed_exact,
    ${deals.position} as position,
    (select json_build_object('id', r.id, 'label', r.name) from organizations r
      where r.id = ${deals.organizationId} and r.deleted_at is null and ${readableBy(ctx, "organization")}) as organization,
    (select json_build_object('id', u.id, 'label', u.name) from users u where u.id = ${deals.ownerId}) as owner`;
}

function toCard(row: CardRow): DealCard {
  return {
    id: row.id,
    version: Number(row.version),
    access: row.access,
    title: row.title,
    amount: row.amount === null ? null : Number(row.amount),
    currency: row.currency,
    probability: row.probability === null ? null : Number(row.probability),
    expectedCloseDate: row.expected_close_date,
    closedAt: row.closed_at,
    stageId: row.stage_id,
    stageChangedAt: row.stage_changed_at,
    organization: row.organization,
    owner: row.owner,
  };
}

function cursorOf(row: CardRow, open: boolean): string {
  return encodeCursor(
    open
      ? { open: true, p: Number(row.position), u: row.updated_exact, i: row.id }
      : { open: false, c: row.changed_exact, i: row.id },
  );
}

/** Access, search and filter of the board (the list's), limited to a pipeline. */
async function boardWhere(ctx: ServiceContext, pipelineId: string, query: { q?: string; filter?: string }) {
  const list = await prepareList(ctx, dealType, { q: query.q, filter: query.filter });
  return { where: and(list.where, eq(deals.pipelineId, pipelineId))!, few: list.few };
}

const OPEN_ORDER = sql`${deals.position} asc, ${deals.updatedAt} desc, ${deals.id} asc`;
const CLOSED_ORDER = sql`${deals.stageChangedAt} desc, ${deals.id} asc`;

function money(rows: { currency: string; amount: string | null }[]): Money[] {
  return rows
    .filter((row) => row.amount !== null)
    .map((row) => ({ currency: row.currency, amount: Number(row.amount) }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

/** `GET /deals/board`. */
export async function dealBoard(ctx: ServiceContext, query: DealBoardQuery): Promise<DealBoard> {
  const pipeline = await getPipeline(ctx.db, query.pipelineId);
  const { where, few } = await boardWhere(ctx, query.pipelineId, query);
  // One short, indexed query per stage, so a stage with thousands of deals
  // costs no more than its first page of cards. They share one copy of the
  // conditions (a long filter times many stages would be too many parameters),
  // which PostgreSQL works into each of them (`not materialized`). For someone
  // who can read only a few deals it is faster to collect those once.
  const cards = (stage: BoardColumn["stage"]) => {
    const order = stage.kind === "open" ? OPEN_ORDER : CLOSED_ORDER;
    return sql`(
      select ${deals}.*, row_number() over (order by ${order}) as rank
      from matching as ${deals}
      where ${deals.stageId} = ${stage.id}::uuid
      order by ${order}
      limit ${BOARD_PAGE_SIZE + 1})`;
  };
  const ranked =
    pipeline.stages.length > 0
      ? await ctx.db.execute<CardRow & { rank: number }>(sql`
          with matching as ${few ? sql`materialized` : sql`not materialized`} (select * from ${deals} where ${where})
          select ${cardColumns(ctx)}, rank
          from (${sql.join(pipeline.stages.map(cards), sql` union all `)}) as ${deals}
          order by stage_id, rank`)
      : { rows: [] };
  const sums = await ctx.db.execute<{
    stage_id: string;
    currency: string;
    count: number;
    amount: string | null;
    weighted: string | null;
  }>(sql`
    select ${deals.stageId} as stage_id, ${deals.currency} as currency, count(*)::int as count,
      sum(${deals.amount})::text as amount,
      round(sum(${deals.amount} * coalesce(${deals.probability}, 0) / 100.0), 2)::text as weighted
    from ${deals} where ${where}
    group by ${deals.stageId}, ${deals.currency}`);

  const columns: BoardColumn[] = pipeline.stages.map((stage) => {
    const open = stage.kind === "open";
    const rows = ranked.rows.filter((row) => row.stage_id === stage.id);
    const page = rows.filter((row) => Number(row.rank) <= BOARD_PAGE_SIZE);
    const stageSums = sums.rows.filter((row) => row.stage_id === stage.id);
    return {
      stage,
      count: stageSums.reduce((total, row) => total + Number(row.count), 0),
      totals: money(stageSums.map((row) => ({ currency: row.currency, amount: row.amount }))),
      weightedTotals: money(stageSums.map((row) => ({ currency: row.currency, amount: row.weighted }))),
      deals: page.map(toCard),
      nextCursor: rows.length > BOARD_PAGE_SIZE ? cursorOf(page[page.length - 1]!, open) : null,
    };
  });
  const { stages: _stages, dealCount: _count, ...rest } = pipeline;
  return { pipeline: rest, columns };
}

/** `GET /deals/board/stage/{stageId}`: the next cards of one column after `cursor`. */
export async function boardStagePage(
  ctx: ServiceContext,
  stageId: string,
  query: BoardStageQuery,
): Promise<BoardStagePage> {
  const stage = await loadStageRow(ctx.db, stageId);
  const open = stage.kind === "open";
  const cursor = decodeCursor(query.cursor, open);
  const { where } = await boardWhere(ctx, stage.pipelineId, query);
  const after = cursor.open
    ? sql`(${deals.position} > ${cursor.p} or (${deals.position} = ${cursor.p} and (${deals.updatedAt} < ${cursor.u}::timestamptz or (${deals.updatedAt} = ${cursor.u}::timestamptz and ${deals.id} > ${cursor.i}::uuid))))`
    : sql`(${deals.stageChangedAt} < ${cursor.c}::timestamptz or (${deals.stageChangedAt} = ${cursor.c}::timestamptz and ${deals.id} > ${cursor.i}::uuid))`;
  const result = await ctx.db.execute<CardRow>(sql`
    select ${cardColumns(ctx)}
    from ${deals}
    where ${where} and ${deals.stageId} = ${stageId}::uuid and ${after}
    order by ${open ? OPEN_ORDER : CLOSED_ORDER}
    limit ${BOARD_PAGE_SIZE + 1}`);
  const page = result.rows.slice(0, BOARD_PAGE_SIZE);
  return {
    deals: page.map(toCard),
    nextCursor: result.rows.length > BOARD_PAGE_SIZE ? cursorOf(page[page.length - 1]!, open) : null,
  };
}
