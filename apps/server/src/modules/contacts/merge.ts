import { and, eq, inArray, sql } from "drizzle-orm";
import type { Contact, ContactMerge } from "@crm/shared/api/contacts";
import { contacts, dealContacts, deals, followUps } from "../../db/schema";
import { actorOf, updatedByColumns } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { refreshSearchText } from "../../core/search-text";
import { assertFieldsWritable } from "../../access/fields";
import { requireAccess } from "../../access/records";
import { roleAllows } from "../../access/rule";
import { conflict, forbidden, validationError } from "../../http/errors";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { ownerAndTeamProblems, requireAccessOnRow } from "../../records/lifecycle";
import { lockDefinitionsShared } from "../../records/locks";
import { ensureTags } from "../../records/tags";
import { notifyOwnerChange } from "../../core/notify";
import type { DbOrTx } from "../../db/client";
import { emailStatusFor } from "../../email/suppression";
import {
  assertEmailsFree,
  contactName,
  eventRepresentation,
  loadContactRow,
  presentContact,
  softDelete,
  type ContactRow,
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
 * Moves everything that points at the source contact to the target. Rows
 * that would duplicate one the target already has (same deal,
 * segment, email or organization) stay with the deleted source.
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
    ["deal_contacts", "deal_id"],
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
  await tx.execute(sql`update form_submissions set contact_id = ${target} where contact_id = ${source}`);
  await tx.execute(sql`update mailing_recipients set contact_id = ${target} where contact_id = ${source}`);
  await tx.execute(
    sql`update follow_ups set entity_id = ${target} where entity_type = 'contact' and entity_id = ${source}`,
  );
}

/**
 * The checks of the link endpoints for the organization and deal links that
 * move to the target (links the target already has stay with the source).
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
    .select({ id: deals.id, ownerId: deals.ownerId, teamId: deals.teamId, deletedAt: deals.deletedAt })
    .from(dealContacts)
    .innerJoin(deals, eq(deals.id, dealContacts.dealId))
    .where(
      and(
        eq(dealContacts.contactId, sourceId),
        sql`${dealContacts.dealId} not in (select deal_id from deal_contacts where contact_id = ${targetId}::uuid)`,
      ),
    )
    .orderBy(deals.id);
  if (!moving.length) return;
  requireScope(ctx, "deals:write");
  await assertFieldsWritable(tx, ctx.principal, "deal", ["contactIds"]);
  for (const deal of moving) await requireAccessOnRow(ctx, tx, "deal", deal, "write");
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
  const actorNow = actorOf(ctx.principal);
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
    const customFields = { ...target.customFields };
    for (const definition of definitions) {
      const fromSource = source.customFields[definition.key];
      if (taken.has(`custom.${definition.key}`)) {
        if (isEmpty(fromSource)) delete customFields[definition.key];
        else customFields[definition.key] = fromSource;
      } else if (isEmpty(customFields[definition.key]) && !isEmpty(fromSource)) {
        customFields[definition.key] = fromSource;
      }
    }
    values.customFields = customFields;
    const changes = diff(target as unknown as Record<string, unknown>, values);
    // diff misses custom values the merge clears.
    for (const key of Object.keys(target.customFields)) {
      if (!(key in customFields)) changes[`custom.${key}`] = [target.customFields[key] ?? null, null];
    }
    await assertFieldsWritable(tx, ctx.principal, "contact", Object.keys(changes));
    await assertLinksMovable(tx, ctx, source.id, target.id);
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
    const [updated] = await tx
      .update(contacts)
      .set({
        ...(values as Partial<ContactRow>),
        version: target.version + 1,
        ...updatedByColumns(actorNow),
      })
      .where(eq(contacts.id, target.id))
      .returning();
    await refreshSearchText(tx, "contact", [target.id]);
    await notifyOwnerChange(tx, ctx, {
      entityType: "contact",
      entityId: target.id,
      title: contactName(updated!),
      previousOwnerId: target.ownerId,
      newOwnerId: updated!.ownerId,
    });
    await addActivity(tx, {
      entityType: "contact",
      entityId: target.id,
      type: "system",
      title: `Merged with ${contactName(source) || "a duplicate"}`,
      metadata: { mergedContactId: source.id },
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "merge",
      entityType: "contact",
      entityId: target.id,
      changes: { ...changes, mergedFrom: source.id },
    });
    await emitEvent(tx, "contact.merged", {
      ...(await eventRepresentation(tx, updated!)),
      mergedContactId: source.id,
    });
    return updated!;
  });
  return presentContact(ctx.db, ctx.principal, row, "manage");
}
