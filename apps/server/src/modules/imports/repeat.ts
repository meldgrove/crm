import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { contactPatchSchema, type Contact } from "@crm/shared/api/contacts";
import { dealPatchSchema, type Deal } from "@crm/shared/api/deals";
import { organizationPatchSchema, type Organization } from "@crm/shared/api/organizations";
import {
  REPEAT_PROBLEMS,
  type ImportRow,
  type ImportRowResult,
  type ImportType,
} from "@crm/shared/api/imports";
import { filterAccessible } from "../../access/records";
import { diff } from "../../core/audit";
import { customChanges } from "../../records/custom-values";
import type { ServiceContext } from "../../core/context";
import { importIdentities } from "../../db/schema";
import { conflict, fieldError, validationError } from "../../http/errors";
import { addOrganizationLink } from "../contacts/links";
import { getContact, updateContact } from "../contacts/service";
import { addDealContact, getDeal, updateDeal } from "../deals/service";
import { getOrganization, updateOrganization } from "../organizations/service";
import type { ImportAdapter, RowValues } from "./adapter";

export function fingerprint(value: unknown): string {
  // A retry can serialize the same mapping or cells in a different order.
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, item: unknown) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : item,
      ),
    )
    .digest("hex");
}

async function identities(ctx: ServiceContext, source: string, type: ImportType, ids: string[]) {
  const rows = await ctx.db
    .select()
    .from(importIdentities)
    .where(
      and(
        eq(importIdentities.source, source),
        eq(importIdentities.entityType, type),
        inArray(importIdentities.externalId, ids),
      ),
    );
  return new Map(rows.map((row) => [row.externalId, row.recordId]));
}

async function references(
  ctx: ServiceContext,
  source: string,
  type: "organization" | "contact",
  field: string,
  ids: string[],
) {
  const matches = await identities(ctx, source, type, ids);
  const visible = await filterAccessible(ctx, type, [...matches.values()]);
  return ids.map((externalId) => {
    const id = matches.get(externalId);
    if (!id || !visible.has(id)) throw fieldError(field, REPEAT_PROBLEMS.missingLink);
    return id;
  });
}

type Current = Contact | Organization | Deal;

async function resolveLinks(ctx: ServiceContext, source: string, values: RowValues, current?: Current) {
  const orgField = values.has("parentExternalId") ? "parentExternalId" : "organizationExternalId";
  const organization = values.get(orgField);
  if (typeof organization === "string") {
    const [id] = await references(ctx, source, "organization", orgField, [organization]);
    const existing =
      current &&
      ("organizationId" in current
        ? current.organizationId
        : "parent" in current
          ? current.parent?.id
          : null);
    if (existing && id !== existing) throw fieldError(orgField, REPEAT_PROBLEMS.differentOrganization);
    values.set(orgField === "parentExternalId" ? "parentId" : "organizationId", id);
    values.delete(orgField);
  }
  const contacts = values.get("contactExternalIds");
  if (typeof contacts === "string") {
    const ids = [...new Set(contacts.split(";").map((id) => id.trim()))];
    if (ids.length > 50 || ids.includes(""))
      throw fieldError("contactExternalIds", REPEAT_PROBLEMS.invalidContactIds);
    const resolved = await references(ctx, source, "contact", "contactExternalIds", ids);
    // Merged contacts lead to the same record.
    values.set(
      "contacts",
      [...new Set(resolved)].map((contactId) => ({ contactId })),
    );
    values.delete("contactExternalIds");
  }
}

async function patchRecord(ctx: ServiceContext, current: Current, raw: Record<string, unknown>) {
  // Even a links-only patch checks and locks the reviewed version before adding links.
  const patch = { ...raw, version: current.version };
  if ("organizations" in current) {
    let result = await updateContact(ctx, current.id, contactPatchSchema.parse(patch));
    for (const { organizationId } of (raw.organizations as { organizationId: string }[] | undefined) ?? []) {
      if (!result.organizations.some((link) => link.organization.id === organizationId))
        result = await addOrganizationLink(ctx, current.id, { organizationId });
    }
    return result;
  }
  if ("contacts" in current) {
    let result = await updateDeal(ctx, current.id, dealPatchSchema.parse(patch));
    for (const { contactId } of (raw.contacts as { contactId: string }[] | undefined) ?? []) {
      if (!result.contacts.some((link) => link.contact.id === contactId))
        result = await addDealContact(ctx, current.id, { contactId });
    }
    return result;
  }
  return updateOrganization(ctx, current.id, organizationPatchSchema.parse(patch));
}

/** Compare normalized service results, including changes implied by a stage move. */
function previewFields(record: Current) {
  const {
    version: _version,
    updatedAt: _at,
    updatedBy: _by,
    customFields: _customFields,
    owner,
    team,
    ...rest
  } = record;
  const fields: Record<string, unknown> = { ...rest, ownerId: owner?.label, teamId: team?.label };
  if ("contacts" in record) {
    for (const key of [
      "contacts",
      "organization",
      "organizationId",
      "stage",
      "pipeline",
      "weightedAmount",
      "stageChangedAt",
    ])
      delete fields[key];
    fields.contactExternalIds = record.contacts.map((link) => link.contact.label);
    fields.organizationExternalId = record.organization?.label;
    fields.pipelineId = record.pipeline.label;
    fields.stageId = record.stage.name;
  } else if ("organizations" in record) {
    delete fields.organizations;
    delete fields.name;
    fields.organizationExternalId = record.organizations.map((link) => link.organization.label);
  } else {
    delete fields.parent;
    fields.parentExternalId = record.parent?.label;
  }
  return fields;
}

/**
 * A merge keeps the merged contact's address as an additional one. When its
 * row makes that address the primary one again, the former primary address
 * stays as an additional address.
 */
function keepAddress(current: Contact, input: Record<string, unknown>) {
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : null;
  if (!email || !current.email || input.additionalEmails || !current.additionalEmails.includes(email)) return;
  input.additionalEmails = [current.email, ...current.additionalEmails.filter((other) => other !== email)];
}

const load = { contact: getContact, organization: getOrganization, deal: getDeal };

/** Executed in the same row savepoint for review (rolled back) and commit. */
export async function repeatRow(
  ctx: ServiceContext,
  adapter: ImportAdapter,
  state: unknown,
  source: string,
  row: ImportRow,
  values: RowValues,
  accepted: Map<string, number>,
  commit: boolean,
): Promise<ImportRowResult> {
  const externalId = values.get("externalId");
  if (typeof externalId !== "string" || externalId.length > 200)
    throw fieldError("externalId", REPEAT_PROBLEMS.invalidId);
  const key = "id:" + externalId;
  if (accepted.has(key)) throw fieldError("externalId", REPEAT_PROBLEMS.repeatedId);
  values.delete("externalId");
  const id = (await identities(ctx, source, adapter.type, [externalId])).get(externalId);
  const current = id ? await load[adapter.type](ctx, id) : undefined;
  if (current?.deletedAt) throw conflict(REPEAT_PROBLEMS.deletedRecord);
  // After a merge, two source IDs can lead to one record. Only one row of a file may change it.
  const target = current && "record:" + current.id;
  if (target && accepted.has(target)) throw conflict(REPEAT_PROBLEMS.sameRecord);
  if (!current) {
    if (adapter.type === "deal" && !values.has("title"))
      throw fieldError("title", REPEAT_PROBLEMS.missingTitle);
    if (adapter.type === "organization" && !values.has("name"))
      throw fieldError("name", REPEAT_PROBLEMS.missingOrganizationName);
    if (adapter.type === "contact" && !values.has("firstName") && !values.has("lastName"))
      throw fieldError("firstName", REPEAT_PROBLEMS.missingContactName);
  }
  await resolveLinks(ctx, source, values, current);
  const raw = adapter.toInput(values, state, current && "stageId" in current ? current : undefined);
  if (!raw.ok) throw validationError(raw.errors);
  if (current && "organizations" in current) keepAddress(current, raw.input);
  const keys = adapter.keys(raw.input);
  if (keys.some((candidate) => accepted.has(candidate.key)) || (await adapter.findExisting(ctx.db, keys, id)))
    throw conflict(adapter.type === "contact" ? REPEAT_PROBLEMS.emailConflict : REPEAT_PROBLEMS.nameConflict);
  const reviewToken = fingerprint([
    source,
    adapter.type,
    externalId,
    row.row,
    raw.input,
    id,
    current?.version,
  ]);
  if (commit && row.reviewToken !== reviewToken) throw conflict(REPEAT_PROBLEMS.reviewAgain);
  const reviewed = {
    row: row.row,
    keys: [target ?? key, ...keys.map((candidate) => candidate.key)],
    reviewToken,
  };
  if (!current) {
    const recordId = await adapter.create(ctx, adapter.schema.parse(raw.input));
    if (!commit) return { ...reviewed, status: "valid" };
    await ctx.db.insert(importIdentities).values({ source, entityType: adapter.type, externalId, recordId });
    return { row: row.row, status: "created", id: recordId };
  }
  const after = await patchRecord(ctx, current, raw.input);
  if (after.version === current.version)
    return { ...(commit ? { row: row.row } : reviewed), status: "unchanged", id: after.id };
  if (commit) return { row: row.row, status: "updated", id: after.id };
  const changes = {
    ...diff(previewFields(current), previewFields(after)),
    ...customChanges(current.customFields, after.customFields),
  };
  return { ...reviewed, status: "update", id: after.id, changes };
}
