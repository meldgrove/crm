import { and, asc, eq, sql } from "drizzle-orm";
import type { Contact, ContactOrganizationInput } from "@crm/shared/api/contacts";
import { assertFieldsWritable } from "../../access/fields";
import { requireAccess } from "../../access/records";
import { actorOf, updatedByColumns } from "../../auth/principal";
import { audit, diff } from "../../core/audit";
import type { ServiceContext } from "../../core/context";
import { emitEvent } from "../../core/events";
import type { Tx } from "../../db/client";
import { contactOrganizations as links, contacts } from "../../db/schema";
import { conflict, notFound, validationError } from "../../http/errors";
import { requireRecordWriter } from "../../records/lifecycle";
import { eventRepresentation, loadContactRow, presentContact, requireOrganization } from "./service";

type Patch = Omit<ContactOrganizationInput, "organizationId">;
export type LinkChange =
  | { kind: "add"; input: ContactOrganizationInput }
  | { kind: "update"; linkId: string; patch: Patch }
  | { kind: "remove"; linkId: string };

function checkDates(start?: string | null, end?: string | null) {
  if (start && end && start > end)
    throw validationError({ endDate: ["The end date is before the start date"] });
}

async function clearPrimary(tx: Tx, contactId: string) {
  await tx
    .update(links)
    .set({ isPrimary: false })
    .where(and(eq(links.contactId, contactId), eq(links.isPrimary, true)));
}

async function changeLink(tx: Tx, contactId: string, change: LinkChange) {
  if (change.kind === "add") {
    const { organizationId, startDate, endDate, role, isPrimary } = change.input;
    checkDates(startDate, endDate);
    // bool_or returns null for an empty set. Compare UUIDs in PostgreSQL so case doesn't matter.
    const [existing] = await tx
      .select({ duplicate: sql<boolean | null>`bool_or(${links.organizationId} = ${organizationId})` })
      .from(links)
      .where(eq(links.contactId, contactId));
    if (existing!.duplicate) throw conflict("This contact is already linked to the organization");
    const primary = isPrimary ?? existing!.duplicate === null;
    if (primary) await clearPrimary(tx, contactId);
    const [link] = await tx
      .insert(links)
      .values({
        contactId,
        organizationId,
        role: role?.trim() || null,
        isPrimary: primary,
        startDate,
        endDate,
      })
      .returning();
    return {
      linkId: link!.id,
      organizationId: link!.organizationId,
      describe: (id: string) => [null, { added: id, isPrimary: primary }],
    };
  }

  const [link] = await tx
    .select()
    .from(links)
    .where(and(eq(links.id, change.linkId), eq(links.contactId, contactId)));
  if (!link) throw notFound("This link no longer exists");
  if (change.kind === "remove") {
    await tx.delete(links).where(eq(links.id, link.id));
    if (link.isPrimary) {
      const [next] = await tx
        .select({ id: links.id })
        .from(links)
        .where(eq(links.contactId, contactId))
        .orderBy(asc(links.createdAt), asc(links.id))
        .limit(1);
      if (next) await tx.update(links).set({ isPrimary: true }).where(eq(links.id, next.id));
    }
    return {
      linkId: null,
      organizationId: link.organizationId,
      describe: (id: string) => [{ removed: id }, null],
    };
  }

  const { startDate = link.startDate, endDate = link.endDate } = change.patch;
  checkDates(startDate, endDate);
  if (change.patch.isPrimary && !link.isPrimary) await clearPrimary(tx, contactId);
  const values = { ...change.patch };
  if (values.role !== undefined) values.role = values.role?.trim() || null;
  if (Object.keys(values).length) await tx.update(links).set(values).where(eq(links.id, link.id));
  const changed = diff(link, values);
  return {
    linkId: link.id,
    organizationId: link.organizationId,
    describe: (id: string) => ({ [id]: changed }),
    changed,
  };
}

/** Both directions authorize their own records before entering the same contact lock. */
export async function writeLink(
  tx: Tx,
  ctx: ServiceContext,
  contactId: string,
  change: LinkChange,
  side: "contact" | "organization",
) {
  await assertFieldsWritable(tx, ctx.principal, "contact", ["organizationId"]);
  await loadContactRow(tx, contactId, { forUpdate: true });
  const result = await changeLink(tx, contactId, change);
  const [row] = await tx
    .update(contacts)
    .set({ version: sql`${contacts.version} + 1`, ...updatedByColumns(actorOf(ctx.principal)) })
    .where(eq(contacts.id, contactId))
    .returning();
  if (side === "organization") {
    await audit(tx, ctx, {
      action: "update",
      entityType: "organization",
      entityId: result.organizationId,
      changes: { contacts: result.describe(contactId) },
    });
  }
  // Contact patches historically use a dotted key. Organization patches nest the same change.
  const changes =
    side === "contact" && result.changed
      ? { [`organizations.${result.organizationId}`]: result.changed }
      : { organizations: result.describe(result.organizationId) };
  await audit(tx, ctx, { action: "update", entityType: "contact", entityId: contactId, changes });
  await emitEvent(tx, "contact.updated", await eventRepresentation(tx, row!));
  return { row: row!, linkId: result.linkId };
}

async function editLink(ctx: ServiceContext, contactId: string, change: LinkChange): Promise<Contact> {
  requireRecordWriter(ctx, "contact");
  const { row, level } = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "contact", contactId, "write", tx);
    if (change.kind === "add") await requireOrganization(ctx, tx, change.input.organizationId);
    const { row } = await writeLink(tx, ctx, contactId, change, "contact");
    return { row, level };
  });
  return presentContact(ctx.db, ctx.principal, row, level);
}

export function addOrganizationLink(ctx: ServiceContext, contactId: string, input: ContactOrganizationInput) {
  return editLink(ctx, contactId, { kind: "add", input });
}

export function updateOrganizationLink(ctx: ServiceContext, contactId: string, linkId: string, patch: Patch) {
  return editLink(ctx, contactId, { kind: "update", linkId, patch });
}

export function removeOrganizationLink(ctx: ServiceContext, contactId: string, linkId: string) {
  return editLink(ctx, contactId, { kind: "remove", linkId });
}
