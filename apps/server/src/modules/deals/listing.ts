import { and, eq, sql, type SQL } from "drizzle-orm";
import Papa from "papaparse";
import { guardFormula } from "@crm/shared/api/imports";
import type {
  DealExportRequest,
  DealListQuery,
  RelatedDeals,
  RelatedDealsQuery,
} from "@crm/shared/api/deals";
import { RELATED_DEALS_LIMIT } from "@crm/shared/api/deals";
import { EXPORT_ROW_LIMIT, type RecordList } from "@crm/shared/api/records";
import { OPTION_COLORS, type OptionColor } from "@crm/shared/custom-fields";
import { roleAtLeast, type AccessLevel } from "@crm/shared/roles";
import { deals } from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { requireAccess, visibleWhere } from "../../access/records";
import { forbidden, validationError } from "../../http/errors";
import { formatCell } from "../../records/export";
import {
  accessLevelSql,
  countRows,
  listInputFromQuery,
  prepareList,
  selectRows,
  type ListInput,
  type PreparedList,
} from "../../records/listing";
import { dealType } from "../../records/types/deal";

/**
 * Deal lists: the record listing engine, optionally limited to one
 * pipeline. Amount cells carry their currency even when the currency column
 * is hidden.
 */

async function prepareDeals(ctx: ServiceContext, input: ListInput, pipelineId: string | undefined) {
  const list = await prepareList(ctx, dealType, input);
  return pipelineId ? { ...list, where: and(list.where, eq(deals.pipelineId, pipelineId))! } : list;
}

/** Adds the currency column when an amount column needs it. */
function withCurrency(list: PreparedList): PreparedList {
  const needs = list.columns.some((field) => field.currency === "currency");
  const currency = list.set.byKey.get("currency");
  if (!needs || !currency || list.columns.includes(currency)) return list;
  return { ...list, columns: [...list.columns, currency] };
}

/** `GET /deals`: one page of the deal list with the total. */
export async function listDeals(ctx: ServiceContext, query: Partial<DealListQuery>): Promise<RecordList> {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 50;
  const list = await prepareDeals(ctx, listInputFromQuery(query), query.pipelineId);
  const [items, total] = await Promise.all([
    selectRows(ctx, withCurrency(list), pageSize, (page - 1) * pageSize),
    countRows(ctx.db, list),
  ]);
  return { items, total, page, pageSize };
}

const BATCH = 1000;

/**
 * `POST /deals/export`: the list as CSV with its search, filters, sort,
 * columns and pipeline; amounts bring the currency column when it is
 * hidden. At most EXPORT_ROW_LIMIT rows; audited.
 */
export async function exportDeals(
  ctx: ServiceContext,
  request: DealExportRequest,
): Promise<{ csv: string; filename: string; rowCount: number }> {
  if (!roleAtLeast(ctx.principal.role, "member")) throw forbidden("Viewers can't export records");
  const list = await prepareDeals(
    ctx,
    {
      q: request.q,
      filter: request.filter,
      sort: request.sort,
      direction: request.direction,
      columns: request.columns,
      ids: request.ids,
    },
    request.pipelineId,
  );
  const total = await countRows(ctx.db, list);
  if (total > EXPORT_ROW_LIMIT) {
    const message = `This view has ${total} deals; exports are limited to ${EXPORT_ROW_LIMIT}. Narrow the search or filters first.`;
    throw validationError({ _: [message] }, message);
  }
  // An amount column brings the currency column with it.
  const exported = withCurrency(list);
  const rows: string[][] = [];
  for (let offset = 0; offset < total; offset += BATCH) {
    const batch = await selectRows(ctx, exported, BATCH, offset);
    for (const row of batch) {
      rows.push(exported.columns.map((field) => formatCell(field, row.values[field.key])));
    }
    if (batch.length < BATCH) break;
  }
  const csv = Papa.unparse(
    { fields: exported.columns.map((field) => guardFormula(field.label)), data: rows },
    { newline: "\r\n" },
  );
  await audit(ctx.db, ctx, {
    action: "export",
    entityType: "deal",
    changes: {
      rowCount: rows.length,
      columns: exported.columns.map((field) => field.key),
      q: request.q ?? null,
      filter: request.filter ?? null,
      pipelineId: request.pipelineId ?? null,
      selected: request.ids?.length ?? null,
    },
  });
  const date = new Date().toISOString().slice(0, 10);
  return { csv, filename: `deals-${date}.csv`, rowCount: rows.length };
}

const color = (value: string): OptionColor =>
  (OPTION_COLORS as readonly string[]).includes(value) ? (value as OptionColor) : "gray";

type RelatedRow = {
  id: string;
  access: AccessLevel;
  title: string;
  amount: string | null;
  currency: string;
  expected_close_date: string | null;
  closed_at: string | null;
  pipeline_id: string;
  pipeline_name: string;
  stage_id: string;
  stage_name: string;
  stage_kind: "open" | "won" | "lost";
  stage_color: string;
  stage_probability: number | null;
  owner: { id: string; label: string } | null;
  role: string | null;
  total: number;
};

/**
 * `GET /deals/related?contactId=…|organizationId=…`: the deals linked to a
 * contact (through deal contacts) or to an organization that the principal
 * can read. The contact or organization must be readable too (404); API
 * keys need `contacts:read` for a contact.
 */
export async function relatedDeals(ctx: ServiceContext, query: RelatedDealsQuery): Promise<RelatedDeals> {
  requireScope(ctx, "deals:read");
  if (!!query.contactId === !!query.organizationId) {
    throw validationError(
      { contactId: ["Send either contactId or organizationId"] },
      "Send either contactId or organizationId",
    );
  }
  let link: SQL;
  let role: SQL;
  if (query.contactId) {
    requireScope(ctx, "contacts:read");
    await requireAccess(ctx, "contact", query.contactId, "read");
    link = sql`exists (select 1 from deal_contacts l where l.deal_id = ${deals.id} and l.contact_id = ${query.contactId}::uuid)`;
    role = sql`(select l.role from deal_contacts l where l.deal_id = ${deals.id} and l.contact_id = ${query.contactId}::uuid)`;
  } else {
    await requireAccess(ctx, "organization", query.organizationId!, "read");
    link = sql`${deals.organizationId} = ${query.organizationId!}::uuid`;
    role = sql`null::text`;
  }
  const result = await ctx.db.execute<RelatedRow>(sql`
    select ${deals.id} as id, ${accessLevelSql(ctx.principal, dealType)} as access, ${deals.title} as title,
      ${deals.amount}::text as amount, ${deals.currency} as currency,
      ${deals.expectedCloseDate}::text as expected_close_date, ${deals.closedAt}::text as closed_at,
      p.id as pipeline_id, p.name as pipeline_name, s.id as stage_id, s.name as stage_name,
      s.kind as stage_kind, s.color as stage_color, s.probability as stage_probability,
      (select json_build_object('id', u.id, 'label', u.name) from users u where u.id = ${deals.ownerId}) as owner,
      ${role} as role, count(*) over ()::int as total
    from ${deals}
    join pipeline_stages s on s.id = ${deals.stageId}
    join pipelines p on p.id = ${deals.pipelineId}
    where ${visibleWhere(ctx, "deal", "read")} and ${link}
    order by (s.kind = 'open') desc, ${deals.expectedCloseDate} asc nulls last, ${deals.closedAt} desc nulls last,
      ${deals.updatedAt} desc, ${deals.id}
    limit ${RELATED_DEALS_LIMIT}`);
  return {
    total: Number(result.rows[0]?.total ?? 0),
    items: result.rows.map((row) => ({
      id: row.id,
      access: row.access,
      title: row.title,
      amount: row.amount === null ? null : Number(row.amount),
      currency: row.currency,
      expectedCloseDate: row.expected_close_date,
      closedAt: row.closed_at,
      pipeline: { id: row.pipeline_id, label: row.pipeline_name },
      stage: {
        id: row.stage_id,
        name: row.stage_name,
        kind: row.stage_kind,
        color: color(row.stage_color),
        probability: row.stage_probability,
      },
      owner: row.owner,
      role: row.role,
    })),
  };
}
