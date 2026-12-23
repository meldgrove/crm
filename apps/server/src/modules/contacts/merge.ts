import { and, eq, inArray, sql } from "drizzle-orm";
import type { Contact, ContactMerge } from "@crm/shared/api/contacts";
import { dealContacts, deals, followUps } from "../../db/schema";
import { actorOf } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { diff } from "../../core/audit";
import { addActivity } from "../../core/activities";
import { assertFieldsWritable } from "../../access/fields";
import { requireAccess } from "../../access/records";
import { roleAllows } from "../../access/rule";
import { conflict, forbidden, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { changeRecord, ownerAndTeamProblems, requireAccessOnRow } from "../../records/lifecycle";
import { lockDefinitionsShared } from "../../records/locks";
import { moveSourceIds } from "../../records/source-ids";
import { ensureTags } from "../../records/tags";
import type { DbOrTx } from "../../db/client";
import { emailStatusFor } from "../../email/suppression";
import { contactIdsOf, dealWriter } from "../deals/service";
import {
  assertEmailsFree,
  contactName,
  contactWriter,
  loadContactRow,
  presentContact,
  softDelete,
} from "./service";

/** Core fields a merge can take from the source contact. */
export const MERGEABLE_FIELDS = [
  "firstName",
  "lastName",
  "salutation",
  "email",
  "phone",
  "mobile",
  "jobTitle",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "website",
  "linkedinUrl",
  "avatarUrl",
  "birthday",
  "notes",
  "source",
  "ownerId",
  "teamId",
] as const;
type MergeableField = (typeof MERGEABLE_FIELDS)[number];

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * Moves relations other than deal links. Duplicates in the same segment,
 * email or organization stay with the deleted source.
 */
async function moveRelations(tx: DbOrTx, sourceId: string, targetId: string) {
  const source = sql`${sourceId}::uuid`;
  const target = sql`${targetId}::uuid`;
  await tx.execute(sql`
    update contact_organizations set contact_id = ${target},
      is_primary = is_primary and not exists (select 1 from contact_organizations t where t.contact_id = ${target} and t.is_primary)
    where contact_id = ${source}
      and organization_id not in (select organization_id from contact_organizations where contact_id = ${target})`);
  const pairs: [string, string][] = [
    ["segment_members", "segment_id"],
    ["email_contacts", "email_id"],
  ];
  for (const [table, key] of pairs) {
    await tx.execute(sql`
      update ${sql.identifier(table)} set contact_id = ${target}
      where contact_id = ${source}
        and ${sql.identifier(key)} not in (select ${sql.identifier(key)} from ${sql.identifier(table)} where contact_id = ${target})`);
  }
  await tx.execute(
    sql`update activities set entity_id = ${target} where entity_type = 'contact' and entity_id = ${source}`,
  );
  await tx.execute(sql`update attendance_evidence set contact_id = ${target} where contact_id = ${source}`);
  await tx.execute(sql`update event_participants set contact_id = ${target} where contact_id = ${source}`);
  await tx.execute(sql`update form_submissions set contact_id = ${target} where contact_id = ${source}`);
  // A queued email is logged on the contact once it is sent.
  await tx.execute(sql`
    update outbound_messages set
      contact_id = case when contact_id = ${source} then ${target} else contact_id end,
      contact_links = coalesce((
        select jsonb_agg(case when link->>'contactId' = ${sourceId} then jsonb_set(link, '{contactId}', to_jsonb(${targetId}::text)) else link end)
        from jsonb_array_elements(contact_links) link), '[]')
    where contact_id = ${source} or contact_links @> ${JSON.stringify([{ contactId: sourceId }])}::jsonb`);
  await tx.execute(sql`update mailing_recipients set contact_id = ${target} where contact_id = ${source}`);
  await tx.execute(
    sql`update follow_ups set entity_id = ${target} where entity_type = 'contact' and entity_id = ${source}`,
  );
}

/**
 * The checks of the link endpoints for the organization and deal links that
 * move to the target (links the target already has stay with the source).
 * Returns the checked link IDs and locks their deals in a fixed order.
 */
async function assertLinksMovable(tx: DbOrTx, ctx: ServiceContext, sourceId: string, targetId: string) {
  const [organizationLink] = await tx
    .execute<{ id: string }>(
      sql`
    select id from contact_organizations
    where contact_id = ${sourceId}::uuid
      and organization_id not in (select organization_id from contact_organizations where contact_id = ${targetId}::uuid)
    limit 1`,
    )
    .then((result) => result.rows);
  if (organizationLink) await assertFieldsWritable(tx, ctx.principal, "contact", ["organizationId"]);
  const moving = await tx
    .select({
      linkId: dealContacts.id,
      id: deals.id,
      ownerId: deals.ownerId,
      teamId: deals.teamId,
      deletedAt: deals.deletedAt,
    })
    .from(dealContacts)
    .innerJoin(deals, eq(deals.id, dealContacts.dealId))
    .where(
      and(
        eq(dealContacts.contactId, sourceId),
        sql`${dealContacts.dealId} not in (select deal_id from deal_contacts where contact_id = ${targetId}::uuid)`,
      ),
    )
    .orderBy(deals.id)
    .for("update", { of: deals });
  if (!moving.length) return moving;
  requireScope(ctx, "deals:write");
  await assertFieldsWritable(tx, ctx.principal, "deal", ["contactIds"]);
  for (const deal of moving) await requireAccessOnRow(ctx, tx, "deal", deal, "write");
  return moving;
}

/**
 * `POST /contacts/merge`: merges the source contact into the target (manage
 * access on both). The target keeps its values except the fields listed in
 * `takeFromSource`; its empty fields are filled from the source. Tags and
 * email addresses are combined (the source's primary address becomes an
 * additional one unless taken). Related records move to the target, the
 * source is deleted, and the target's timeline and history note the merge.
 */
export async function mergeContacts(ctx: ServiceContext, input: ContactMerge): Promise<Contact> {
  requireScope(ctx, "contacts:write");
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
  // The database compares ids without case: the same contact must not be merged into itself.
  const sourceId = input.sourceId.toLowerCase();
  const targetId = input.targetId.toLowerCase();
  if (sourceId === targetId) throw validationError({ sourceId: ["Choose two different contacts"] });
  const taken = new Set(input.takeFromSource ?? []);
  const row = await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "contact", sourceId, "manage", tx);
    await requireAccess(ctx, "contact", targetId, "manage", tx);
    await lockDefinitionsShared(tx, "contact");
    // Lock both rows in a fixed order.
    const [firstId, secondId] = [sourceId, targetId].sort();
    await loadContactRow(tx, firstId!, { forUpdate: true });
    await loadContactRow(tx, secondId!, { forUpdate: true });
    const source = await loadContactRow(tx, sourceId);
    const target = await loadContactRow(tx, targetId);
    const definitions = await loadCustomDefinitions(tx, "contact");

    const unknown = [...taken].filter((key) => {
      const custom = customKeyOf(key);
      if (custom !== null) return !definitions.some((definition) => definition.key === custom);
      return !(MERGEABLE_FIELDS as readonly string[]).includes(key);
    });
    if (unknown.length > 0)
      throw validationError({ takeFromSource: [`Can't take these fields: ${unknown.join(", ")}`] });

    const values: Record<string, unknown> = {};
    for (const key of MERGEABLE_FIELDS) {
      const fromSource = source[key as MergeableField];
      if (taken.has(key) || (isEmpty(target[key as MergeableField]) && !isEmpty(fromSource))) {
        values[key] = fromSource;
      }
    }
    // The source's owner and team must still be choosable: asked for, or else they are not taken.
    const problems = await ownerAndTeamProblems(
      tx,
      values.ownerId !== target.ownerId ? (values.ownerId as string | null | undefined) : undefined,
      values.teamId !== target.teamId ? (values.teamId as string | null | undefined) : undefined,
    );
    for (const [key, messages] of Object.entries(problems)) {
      if (taken.has(key)) throw validationError({ [key]: messages }, `Can't merge: ${messages[0]}`);
      delete values[key];
    }
    const firstName = "firstName" in values ? values.firstName : target.firstName;
    const lastName = "lastName" in values ? values.lastName : target.lastName;
    if (isEmpty(firstName) && isEmpty(lastName)) {
      throw validationError({ takeFromSource: ["The merged contact needs a first or last name"] });
    }
    const primary = ("email" in values ? values.email : target.email) as string | null;
    const addresses = [
      ...target.additionalEmails,
      ...source.additionalEmails,
      ...[target.email, source.email].filter((email): email is string => !!email),
    ];
    const additional = [...new Set(addresses)].filter((email) => email !== primary);
    values.additionalEmails = additional;
    values.tags = await ensureTags(tx, [...target.tags, ...source.tags]);
    const selected: Record<string, unknown> = {};
    for (const { key, isArchived } of definitions) {
      const fromSource = source.customFields[key];
      const fill = !isArchived && isEmpty(target.customFields[key]) && !isEmpty(fromSource);
      if (fill || taken.has(`custom.${key}`)) selected[key] = fromSource ?? null;
    }
    const custom = applyCustomValues(
      definitions,
      selected,
      target.customFields,
      "update",
      source.customFields,
    );
    const changes = { ...diff(target, values), ...custom.changes };
    values.customFields = custom.values;
    await assertFieldsWritable(tx, ctx.principal, "contact", Object.keys(changes));
    const movingDeals = await assertLinksMovable(tx, ctx, source.id, target.id);
    // Saving a follow-up locks its contact (locked above), but does not bump the version.
    const actions = await tx
      .select({ entityId: followUps.entityId })
      .from(followUps)
      .where(and(eq(followUps.entityType, "contact"), inArray(followUps.entityId, [source.id, target.id])));
    if (actions.length > 1) throw conflict("Resolve one of the two follow-ups before merging.");

    // Delete the source first: its addresses are free once it is inactive.
    await softDelete(tx, ctx, source.id, { mergedInto: target.id });
    await assertEmailsFree(tx, primary, additional, [target.id, source.id]);
    const status = await emailStatusFor(tx, primary, additional);
    if (status !== target.emailStatus) {
      values.emailStatus = status;
      values.emailStatusChangedAt = new Date();
      changes.emailStatus = [target.emailStatus, status];
    }
    await moveRelations(tx, source.id, target.id);
    await moveSourceIds(tx, "contact", source.id, target.id);
    const updated = await changeRecord(tx, ctx, contactWriter, target, {
      values,
      changes: { ...changes, mergedFrom: source.id },
      as: { action: "merge", topic: "contact.merged", data: { mergedContactId: source.id } },
    });
    for (const deal of movingDeals) {
      // An unlink can commit while the merge waits for a deal lock. Only move
      // the checked link and only record a change if it was still there.
      const before = await contactIdsOf(tx, deal.id);
      const moved = await tx
        .update(dealContacts)
        .set({ contactId: target.id })
        .where(and(eq(dealContacts.id, deal.linkId), eq(dealContacts.contactId, source.id)));
      if (!moved.rowCount) continue;
      await changeRecord(tx, ctx, dealWriter, deal, {
        changes: { contactIds: [before, await contactIdsOf(tx, deal.id)] },
      });
    }
    await addActivity(tx, {
      entityType: "contact",
      entityId: target.id,
      type: "system",
      title: `Merged with ${contactName(source) || "a duplicate"}`,
      metadata: { mergedContactId: source.id },
      actor: actorOf(ctx.principal),
    });
    return updated;
  });
  return presentContact(ctx.db, ctx.principal, row, "manage");
}
