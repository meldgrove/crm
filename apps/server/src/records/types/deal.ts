import { asc, eq, sql } from "drizzle-orm";
import type { FieldOption, OptionColor } from "@crm/shared/custom-fields";
import { OPTION_COLORS } from "@crm/shared/custom-fields";
import type { DbOrTx } from "../../db/client";
import { deals, pipelineStages, pipelines } from "../../db/schema";
import { lifecycleFields, ownershipFields, type RecordTypeDefinition } from "../definition";

const color = (value: string): OptionColor =>
  (OPTION_COLORS as readonly string[]).includes(value) ? (value as OptionColor) : "gray";

/** Pipelines as select options, in display order; inactive ones are archived. */
export async function pipelineOptions(db: DbOrTx): Promise<FieldOption[]> {
  const rows = await db
    .select({ id: pipelines.id, name: pipelines.name, isActive: pipelines.isActive })
    .from(pipelines)
    .orderBy(asc(pipelines.displayOrder), asc(pipelines.name), asc(pipelines.id));
  return rows.map((row) => ({ value: row.id, label: row.name, color: "gray", archived: !row.isActive }));
}

/**
 * Stages of every pipeline as select options, in pipeline and stage order.
 * With more than one pipeline the label names the pipeline too, so filters
 * stay clear ("Grants · Proposal").
 */
export async function stageOptions(db: DbOrTx): Promise<FieldOption[]> {
  const rows = await db
    .select({
      id: pipelineStages.id,
      name: pipelineStages.name,
      color: pipelineStages.color,
      pipelineId: pipelines.id,
      pipelineName: pipelines.name,
      isActive: pipelines.isActive,
    })
    .from(pipelineStages)
    .innerJoin(pipelines, eq(pipelines.id, pipelineStages.pipelineId))
    .orderBy(
      asc(pipelines.displayOrder),
      asc(pipelines.name),
      asc(pipelines.id),
      asc(pipelineStages.displayOrder),
      asc(pipelineStages.id),
    );
  const several = new Set(rows.map((row) => row.pipelineId)).size > 1;
  return rows.map((row) => ({
    value: row.id,
    label: several ? `${row.pipelineName} · ${row.name}` : row.name,
    color: color(row.color),
    archived: !row.isActive,
  }));
}

/** SQL: a contact's display name under alias `r`. */
const contactLabel = sql`coalesce(nullif(trim(concat_ws(' ', r.first_name, r.last_name)), ''), r.email, '')`;

export const dealType: RecordTypeDefinition = {
  type: "deal",
  table: deals,
  noun: { one: "deal", other: "deals" },
  scopes: { read: "deals:read", write: "deals:write" },
  defaultSort: { field: "updatedAt", direction: "desc" },
  customFields: true,
  fields: [
    {
      key: "title",
      label: "Title",
      kind: "text",
      sql: deals.title,
      primary: true,
      editable: true,
      required: true,
    },
    {
      key: "pipelineId",
      label: "Pipeline",
      description: "Moving a deal to another pipeline also needs a stage of that pipeline.",
      kind: "select",
      sql: sql`${deals.pipelineId}::text`,
      input: true,
      loadOptions: pipelineOptions,
    },
    {
      key: "stageId",
      label: "Stage",
      kind: "select",
      sql: sql`${deals.stageId}::text`,
      input: true,
      defaultVisible: true,
      loadOptions: stageOptions,
    },
    {
      key: "amount",
      label: "Amount",
      kind: "currency",
      sql: deals.amount,
      currency: "currency",
      editable: true,
      defaultVisible: true,
    },
    { key: "currency", label: "Currency", kind: "text", sql: deals.currency, editable: true },
    { key: "probability", label: "Probability (%)", kind: "number", sql: deals.probability, editable: true },
    {
      key: "weightedAmount",
      label: "Weighted amount",
      description: "Amount × probability",
      kind: "currency",
      sql: sql`round(${deals.amount} * coalesce(${deals.probability}, 0) / 100.0, 2)`,
      currency: "currency",
    },
    {
      key: "expectedCloseDate",
      label: "Expected close date",
      kind: "date",
      sql: deals.expectedCloseDate,
      editable: true,
      defaultVisible: true,
    },
    {
      key: "closedAt",
      label: "Closed on",
      description: "Set when the deal is moved to a won or lost stage.",
      kind: "date",
      sql: deals.closedAt,
      editable: true,
    },
    { key: "stageChangedAt", label: "In stage since", kind: "datetime", sql: deals.stageChangedAt },
    {
      key: "organizationId",
      label: "Organization",
      kind: "relation",
      input: true,
      defaultVisible: true,
      relation: {
        entityType: "organization",
        from: sql`organizations r`,
        where: sql`r.id = ${deals.organizationId}`,
        label: sql`r.name`,
      },
    },
    {
      key: "contactIds",
      label: "Contacts",
      description: "Filters match every linked contact; the list shows the first one.",
      kind: "relation",
      input: true,
      relation: {
        entityType: "contact",
        from: sql`deal_contacts l join contacts r on r.id = l.contact_id`,
        where: sql`l.deal_id = ${deals.id}`,
        label: contactLabel,
        orderBy: sql`l.created_at, r.id`,
      },
    },
    { key: "description", label: "Description", kind: "textarea", sql: deals.description, editable: true },
    { key: "tags", label: "Tags", kind: "tags", sql: deals.tags, editable: true },
    ...ownershipFields(deals),
    ...lifecycleFields(deals),
  ],
};
