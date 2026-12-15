import { sha256 } from "../../core/crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { OrganizationPair, OrganizationMerge } from "@crm/shared/api/organizations";
import { assertFieldsWritable } from "../../access/fields";
import { loadGrants, requireAccess } from "../../access/records";
import { actorOf, updatedByColumns } from "../../auth/principal";
import { addActivity, relatedActivityVisible } from "../../core/activities";
import { audit, diff } from "../../core/audit";
import { requireScope, type ServiceContext } from "../../core/context";
import { emitEvent } from "../../core/events";
import { refreshSearchText } from "../../core/search-text";
import type { Tx } from "../../db/client";
import {
  activities,
  contacts,
  contactOrganizations as links,
  deals,
  followUps,
  organizations,
} from "../../db/schema";
import { conflict, fieldError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { loadCustomDefinitions } from "../../records/fields";
import { markDeleted, requireAccessOnRow } from "../../records/lifecycle";
import { lockDefinitionsShared } from "../../records/locks";
import { ensureTags } from "../../records/tags";
import { eventRepresentation as contactEvent } from "../contacts/service";
import { eventRepresentation as dealEvent } from "../deals/service";
import {
  assertParent,
  eventRepresentation,
  loadOrganizationRow,
  organizationWriter,
  presentOrganization,
  requireWriter,
  TEXT_FIELDS,
} from "./service";

async function audience(tx: Tx, id: string) {
  return (await loadGrants(tx, "organization", id))
    .map((g) => [g.principalType, g.principalId, g.level].join("/"))
    .sort()
    .join(",");
}

// The preview and commit use the same permission checks and relation inventory.
async function inspect(ctx: ServiceContext, tx: Tx, pair: OrganizationPair) {
  requireWriter(ctx);
  requireScope(ctx, "organizations:read");
  const sourceId = pair.sourceId.toLowerCase(),
    targetId = pair.targetId.toLowerCase();
  if (sourceId === targetId) throw fieldError("sourceId", "Choose two different organizations");
  await lockDefinitionsShared(tx, "organization");
  const rows = [];
  for (const id of [sourceId, targetId].sort()) {
    rows.push(await loadOrganizationRow(tx, id, { forUpdate: true }));
    await requireAccess(ctx, "organization", id, "manage", tx);
  }
  const source = rows.find((r) => r.id === sourceId)!;
  const target = rows.find((r) => r.id === targetId)!;
  const sharing = await audience(tx, sourceId);
  if (
    source.ownerId !== target.ownerId ||
    source.teamId !== target.teamId ||
    sharing !== (await audience(tx, targetId))
  )
    throw conflict("Match the owners, teams and sharing permissions before merging.");
  await assertParent(ctx, tx, sourceId, targetId);
  await assertParent(ctx, tx, targetId, sourceId);
  if (source.parentId && target.parentId && target.parentId !== source.parentId)
    throw conflict("Choose the same parent on both organizations before merging.");
  if (source.parentId && !target.parentId) {
    const [parent] = await tx
      .select({
        id: organizations.id,
        ownerId: organizations.ownerId,
        teamId: organizations.teamId,
        deletedAt: organizations.deletedAt,
      })
      .from(organizations)
      .where(eq(organizations.id, source.parentId));
    if (parent) await requireAccessOnRow(ctx, tx, "organization", parent, "read");
  }

  // Saving a follow-up locks its organization, but does not bump the record version.
  const actions = await tx
    .select({ entityId: followUps.entityId, revision: followUps.revision })
    .from(followUps)
    .where(and(eq(followUps.entityType, "organization"), inArray(followUps.entityId, [sourceId, targetId])));
  if (actions.length > 1) throw conflict("Resolve one of the two follow-ups before merging.");

  const affiliations = await tx
    .select()
    .from(links)
    .where(inArray(links.organizationId, [sourceId, targetId]))
    .orderBy(links.id)
    .for("update");
  const moving = affiliations.filter((l) => l.organizationId === sourceId);
  const existing = new Map(
    affiliations.filter((l) => l.organizationId === targetId).map((l) => [l.contactId, l]),
  );
  // Deleted records keep their links (for a restore): they move too, without update events.
  const children = await tx
    .select({
      id: organizations.id,
      version: organizations.version,
      ownerId: organizations.ownerId,
      teamId: organizations.teamId,
      deletedAt: organizations.deletedAt,
    })
    .from(organizations)
    .where(eq(organizations.parentId, sourceId))
    .orderBy(organizations.id)
    .for("update");
  const linkedDeals = await tx
    .select({
      id: deals.id,
      version: deals.version,
      ownerId: deals.ownerId,
      teamId: deals.teamId,
      deletedAt: deals.deletedAt,
    })
    .from(deals)
    .where(eq(deals.organizationId, sourceId))
    .orderBy(deals.id)
    .for("update");
  const movingContacts = new Map<
    string,
    { id: string; ownerId: string | null; teamId: string | null; deletedAt: Date | null }
  >();
  if (moving.length) {
    requireScope(ctx, "contacts:read");
    await assertFieldsWritable(tx, ctx.principal, "contact", ["organizationId"]);
    const rows = await tx
      .select({
        id: contacts.id,
        ownerId: contacts.ownerId,
        teamId: contacts.teamId,
        deletedAt: contacts.deletedAt,
      })
      .from(contacts)
      .where(
        inArray(
          contacts.id,
          moving.map((link) => link.contactId),
        ),
      )
      .orderBy(contacts.id)
      .for("update");
    for (const row of rows) movingContacts.set(row.id, row);
  }
  for (const link of moving) {
    await requireAccessOnRow(ctx, tx, "contact", movingContacts.get(link.contactId)!, "read");
    const other = existing.get(link.contactId);
    const start = other?.startDate ?? link.startDate;
    const end = other?.endDate ?? link.endDate;
    if (
      (start && end && start > end) ||
      (other &&
        (["role", "startDate", "endDate"] as const).some((k) => other[k] && link[k] && other[k] !== link[k]))
    )
      throw conflict("Resolve conflicting contact roles or dates before merging.");
  }
  if (children.length) await assertFieldsWritable(tx, ctx.principal, "organization", ["parentId"]);
  for (const child of children) await requireAccessOnRow(ctx, tx, "organization", child, "write");
  if (linkedDeals.length) {
    requireScope(ctx, "deals:write");
    await assertFieldsWritable(tx, ctx.principal, "deal", ["organizationId"]);
  }
  for (const deal of linkedDeals) await requireAccessOnRow(ctx, tx, "deal", deal, "write");
  const timeline = await tx
    .select({ id: activities.id, updatedAt: activities.updatedAt })
    .from(activities)
    .where(and(eq(activities.entityType, "organization"), eq(activities.entityId, sourceId)))
    .orderBy(activities.id)
    .for("update");
  const revision = sha256(
    JSON.stringify([
      source.id,
      source.version,
      sharing,
      target.id,
      target.version,
      actions,
      moving,
      moving.map((l) => existing.get(l.contactId)),
      children,
      linkedDeals,
      timeline,
    ]),
  );
  return { source, target, moving, movingContacts, existing, children, linkedDeals, timeline, revision };
}

export async function previewOrganizationMerge(ctx: ServiceContext, pair: OrganizationPair) {
  return ctx.db.transaction(async (tx) => {
    const { source, target, moving, children, linkedDeals, revision } = await inspect(ctx, tx, pair);
    const [total] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(activities)
      .where(
        and(
          eq(activities.entityType, "organization"),
          eq(activities.entityId, source.id),
          sql`deleted_at is null`,
          relatedActivityVisible(ctx),
        ),
      );
    return {
      source: await presentOrganization(tx, ctx.principal, source, "manage"),
      target: await presentOrganization(tx, ctx.principal, target, "manage"),
      contacts: moving.length,
      children: children.length,
      deals: linkedDeals.length,
      activities: total!.count,
      revision,
    };
  });
}

export async function mergeOrganizations(ctx: ServiceContext, input: OrganizationMerge) {
  return ctx.db.transaction(async (tx) => {
    const { source, target, moving, movingContacts, existing, children, linkedDeals, timeline, revision } =
      await inspect(ctx, tx, input);
    if (input.revision !== revision) throw conflict("The records changed. Review the merge again.");
    const actor = actorOf(ctx.principal);
    const stamp = { ...updatedByColumns(actor), version: sql`version + 1` };
    const definitions = await loadCustomDefinitions(tx, "organization");
    const allowed = new Set<string>([
      ...TEXT_FIELDS,
      "email",
      ...definitions.filter((d) => !d.isArchived).map((d) => "custom." + d.key),
    ]);
    const take = new Set(input.takeFromSource);
    for (const key of take)
      if (!allowed.has(key)) throw fieldError("takeFromSource", "Choose a field from the preview");
    const custom = applyCustomValues(
      definitions,
      Object.fromEntries(Object.entries(source.customFields).filter(([key]) => take.has("custom." + key))),
      target.customFields,
      "update",
      source.customFields,
    );
    const values = {
      ...Object.fromEntries(
        [...TEXT_FIELDS, "email" as const]
          .filter((key) => take.has(key) && source[key] !== null)
          .map((key) => [key, source[key]]),
      ),
      parentId: target.parentId ?? source.parentId,
      tags: await ensureTags(tx, [...target.tags, ...source.tags]),
    };
    const changes = { ...diff(target, values), ...custom.changes };
    await assertFieldsWritable(tx, ctx.principal, "organization", Object.keys(changes));
    const [kept] = await tx
      .update(organizations)
      .set({ ...values, customFields: custom.values, ...stamp })
      .where(eq(organizations.id, target.id))
      .returning();
    await refreshSearchText(tx, "organization", [target.id]);
    for (const link of moving) {
      const other = existing.get(link.contactId);
      if (other) {
        await tx.delete(links).where(eq(links.id, link.id));
        await tx
          .update(links)
          .set({
            role: other.role ?? link.role,
            startDate: other.startDate ?? link.startDate,
            endDate: other.endDate ?? link.endDate,
            isPrimary: other.isPrimary || link.isPrimary,
          })
          .where(eq(links.id, other.id));
      } else await tx.update(links).set({ organizationId: target.id }).where(eq(links.id, link.id));
      const [row] = await tx.update(contacts).set(stamp).where(eq(contacts.id, link.contactId)).returning();
      await audit(tx, ctx, {
        entityType: "contact",
        entityId: link.contactId,
        action: "update",
        changes: { organizations: [source.id, target.id] },
      });
      if (!movingContacts.get(link.contactId)!.deletedAt)
        await emitEvent(tx, "contact.updated", await contactEvent(tx, row!));
    }
    for (const { id, deletedAt } of children) {
      const [row] = await tx
        .update(organizations)
        .set({ ...stamp, parentId: target.id })
        .where(eq(organizations.id, id))
        .returning();
      await audit(tx, ctx, {
        entityType: "organization",
        entityId: id,
        action: "update",
        changes: { parentId: [source.id, target.id] },
      });
      if (!deletedAt) await emitEvent(tx, "organization.updated", await eventRepresentation(tx, row!));
    }
    for (const { id, deletedAt } of linkedDeals) {
      const [row] = await tx
        .update(deals)
        .set({ ...stamp, organizationId: target.id })
        .where(eq(deals.id, id))
        .returning();
      await audit(tx, ctx, {
        entityType: "deal",
        entityId: id,
        action: "update",
        changes: { organizationId: [source.id, target.id] },
      });
      if (!deletedAt) await emitEvent(tx, "deal.updated", await dealEvent(tx, row!));
    }
    await refreshSearchText(
      tx,
      "contact",
      moving.map((link) => link.contactId),
    );
    await refreshSearchText(
      tx,
      "deal",
      linkedDeals.map((deal) => deal.id),
    );
    await refreshSearchText(
      tx,
      "organization",
      children.map((child) => child.id),
    );
    if (timeline.length)
      await tx
        .update(activities)
        .set({ entityId: target.id })
        .where(and(eq(activities.entityType, "organization"), eq(activities.entityId, source.id)));
    await tx
      .update(followUps)
      .set({ entityId: target.id })
      .where(and(eq(followUps.entityType, "organization"), eq(followUps.entityId, source.id)));
    const deleted = await markDeleted(tx, ctx, organizationWriter, source.id, { mergedInto: target.id });
    await addActivity(tx, {
      entityType: "organization",
      entityId: target.id,
      type: "system",
      title: `Merged with ${source.name}`,
      metadata: { mergedOrganizationId: source.id },
      actor,
    });
    await audit(tx, ctx, {
      entityType: "organization",
      entityId: target.id,
      action: "merge",
      changes: { ...changes, mergedFrom: source.id },
    });
    await emitEvent(tx, "organization.deleted", await eventRepresentation(tx, deleted));
    await emitEvent(tx, "organization.updated", await eventRepresentation(tx, kept!));
    return presentOrganization(tx, ctx.principal, kept!, "manage");
  });
}
