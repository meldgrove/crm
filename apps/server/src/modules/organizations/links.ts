import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, count, desc, eq, sql, type SQL } from "drizzle-orm";
import type {
  OrganizationContact,
  OrganizationContactInput,
  OrganizationContactList,
  OrganizationContactPatch,
} from "@crm/shared/api/organizations";
import type { DbOrTx } from "../../db/client";
import { contactOrganizations, contacts } from "../../db/schema";
import { actorOf, updatedByColumns } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { emitEvent } from "../../core/events";
import { assertFieldsWritable } from "../../access/fields";
import { requireAccess, visibleWhere } from "../../access/records";
import { AppError, conflict, notFound, validationError } from "../../http/errors";
import { eventRepresentation as contactEventRepresentation } from "../contacts/service";
import { cleanText, loadOrganizationRow, READ_SCOPE, requireWriter } from "./service";

/**
 * Contacts linked to an organization, managed from the organization's side.
 * The links are the same rows a contact lists under `organizations`
 * (`contact_organizations`); a contact has at most one primary organization.
 *
 * Access: listing needs read access to the organization and shows only
 * contacts the principal can read. Changing links needs write access to
 * the organization and read access to the contact (API keys:
 * `organizations:write` and `contacts:read`), and respects field
 * permissions on the contact's organization field. A link change bumps the
 * contact's version and sends `contact.updated`, because the contact's
 * representation lists its organizations.
 */

const linkColumns = {
  linkId: contactOrganizations.id,
  contactId: contacts.id,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  email: contacts.email,
  jobTitle: contacts.jobTitle,
  role: contactOrganizations.role,
  isPrimary: contactOrganizations.isPrimary,
  startDate: contactOrganizations.startDate,
  endDate: contactOrganizations.endDate,
};

function selectLinks(db: DbOrTx, where: SQL | undefined) {
  return db
    .select(linkColumns)
    .from(contactOrganizations)
    .innerJoin(contacts, eq(contacts.id, contactOrganizations.contactId))
    .where(where);
}

type LinkRow = Awaited<ReturnType<typeof selectLinks>>[number];

function presentLink(row: LinkRow): OrganizationContact {
  return {
    linkId: row.linkId,
    contact: {
      id: row.contactId,
      label: [row.firstName, row.lastName].filter((part) => part?.trim()).join(" "),
    },
    email: row.email,
    jobTitle: row.jobTitle,
    role: row.role,
    isPrimary: row.isPrimary,
    startDate: row.startDate,
    endDate: row.endDate,
  };
}

/** `GET /organizations/{id}/contacts`: linked contacts the principal can read, by name. */
export async function listOrganizationContacts(
  ctx: ServiceContext,
  organizationId: string,
  query: { page?: number; pageSize?: number } = {},
): Promise<OrganizationContactList> {
  requireScope(ctx, READ_SCOPE);
  requireScope(ctx, "contacts:read");
  // Administrators also see the links of a deleted organization (they stay until it is restored).
  const organization = await loadOrganizationRow(ctx.db, organizationId, {
    includeDeleted: roleAtLeast(ctx.principal.role, "admin"),
  });
  if (!organization.deletedAt) await requireAccess(ctx, "organization", organizationId, "read");
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 100;
  const where = and(
    eq(contactOrganizations.organizationId, organizationId),
    visibleWhere(ctx, "contact", "read"),
  );
  const [rows, [total]] = await Promise.all([
    selectLinks(ctx.db, where)
      .orderBy(
        desc(contactOrganizations.isPrimary),
        sql`lower(${contacts.lastName}) nulls last`,
        sql`lower(${contacts.firstName}) nulls last`,
        asc(contacts.id),
      )
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    ctx.db
      .select({ total: count() })
      .from(contactOrganizations)
      .innerJoin(contacts, eq(contacts.id, contactOrganizations.contactId))
      .where(where),
  ]);
  return { items: rows.map(presentLink), total: Number(total?.total ?? 0), page, pageSize };
}

function checkDates(start: string | null | undefined, end: string | null | undefined) {
  if (start && end && start > end)
    throw validationError({ endDate: ["The end date is before the start date"] });
}

async function requireContact(ctx: ServiceContext, db: DbOrTx, contactId: string) {
  try {
    await requireAccess(ctx, "contact", contactId, "read", db);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw validationError({ contactId: ["Choose a contact you can see"] });
  }
}

/**
 * One link change: checks access, locks the contact (which serializes its
 * primary flag with the contact's own link endpoints), runs `work`, then
 * bumps the contact and records the change on both records.
 */
async function linkWrite(
  ctx: ServiceContext,
  organizationId: string,
  contactId: (tx: DbOrTx) => Promise<string>,
  work: (
    tx: DbOrTx,
    contactId: string,
  ) => Promise<{ linkId: string | null; organization: unknown; contact: unknown }>,
): Promise<OrganizationContact | null> {
  requireWriter(ctx);
  requireScope(ctx, "contacts:read");
  return ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "organization", organizationId, "write", tx, true);
    const id = await contactId(tx);
    await assertFieldsWritable(tx, ctx.principal, "contact", ["organizationId"]);
    await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, id)).for("update");
    const changes = await work(tx, id);
    const [contact] = await tx
      .update(contacts)
      .set({ version: sql`${contacts.version} + 1`, ...updatedByColumns(actorOf(ctx.principal)) })
      .where(eq(contacts.id, id))
      .returning();
    await audit(tx, ctx, {
      action: "update",
      entityType: "organization",
      entityId: organizationId,
      changes: { contacts: changes.organization },
    });
    await audit(tx, ctx, {
      action: "update",
      entityType: "contact",
      entityId: id,
      changes: { organizations: changes.contact },
    });
    await emitEvent(tx, "contact.updated", await contactEventRepresentation(tx, contact!));
    if (!changes.linkId) return null;
    const [row] = await selectLinks(tx, eq(contactOrganizations.id, changes.linkId));
    return row ? presentLink(row) : null;
  });
}

async function clearPrimary(tx: DbOrTx, contactId: string) {
  await tx
    .update(contactOrganizations)
    .set({ isPrimary: false })
    .where(and(eq(contactOrganizations.contactId, contactId), eq(contactOrganizations.isPrimary, true)));
}

/** The oldest remaining link of the contact becomes primary. */
async function promoteNext(tx: DbOrTx, contactId: string) {
  const [next] = await tx
    .select({ id: contactOrganizations.id })
    .from(contactOrganizations)
    .where(eq(contactOrganizations.contactId, contactId))
    .orderBy(asc(contactOrganizations.createdAt), asc(contactOrganizations.id))
    .limit(1);
  if (next) {
    await tx
      .update(contactOrganizations)
      .set({ isPrimary: true })
      .where(eq(contactOrganizations.id, next.id));
  }
}

/**
 * `POST /organizations/{id}/contacts`: links a contact. The link becomes the
 * contact's primary organization when asked, or when it is its only one.
 */
export async function addOrganizationContact(
  ctx: ServiceContext,
  organizationId: string,
  input: OrganizationContactInput,
): Promise<OrganizationContact> {
  checkDates(input.startDate, input.endDate);
  const link = await linkWrite(
    ctx,
    organizationId,
    async (tx) => {
      await requireContact(ctx, tx, input.contactId);
      return input.contactId;
    },
    async (tx, contactId) => {
      const existing = await tx
        .select({ id: contactOrganizations.id, organizationId: contactOrganizations.organizationId })
        .from(contactOrganizations)
        .where(eq(contactOrganizations.contactId, contactId));
      if (existing.some((link) => link.organizationId === organizationId)) {
        throw conflict("This contact is already linked to the organization");
      }
      const primary = input.isPrimary ?? existing.length === 0;
      if (primary) await clearPrimary(tx, contactId);
      const [created] = await tx
        .insert(contactOrganizations)
        .values({
          contactId,
          organizationId,
          role: cleanText(input.role) ?? null,
          isPrimary: primary,
          startDate: input.startDate ?? null,
          endDate: input.endDate ?? null,
        })
        .returning({ id: contactOrganizations.id });
      return {
        linkId: created!.id,
        organization: [null, { added: contactId, isPrimary: primary }],
        contact: [null, { added: organizationId, isPrimary: primary }],
      };
    },
  );
  return link!;
}

/** The link, which must belong to the organization and to a contact the principal can read. */
async function loadLink(ctx: ServiceContext, db: DbOrTx, organizationId: string, linkId: string) {
  const [link] = await db
    .select()
    .from(contactOrganizations)
    .where(and(eq(contactOrganizations.id, linkId), eq(contactOrganizations.organizationId, organizationId)));
  if (!link) throw notFound("This link no longer exists");
  try {
    await requireAccess(ctx, "contact", link.contactId, "read", db);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw notFound("This link no longer exists");
  }
  return link;
}

/** `PATCH /organizations/{id}/contacts/{linkId}`: role, dates and the contact's primary flag. */
export async function updateOrganizationContact(
  ctx: ServiceContext,
  organizationId: string,
  linkId: string,
  patch: OrganizationContactPatch,
): Promise<OrganizationContact> {
  const link = await linkWrite(
    ctx,
    organizationId,
    async (tx) => (await loadLink(ctx, tx, organizationId, linkId)).contactId,
    async (tx, contactId) => {
      const [link] = await tx
        .select()
        .from(contactOrganizations)
        .where(and(eq(contactOrganizations.id, linkId), eq(contactOrganizations.contactId, contactId)));
      if (!link) throw notFound("This link no longer exists");
      checkDates(
        patch.startDate !== undefined ? patch.startDate : link.startDate,
        patch.endDate !== undefined ? patch.endDate : link.endDate,
      );
      if (patch.isPrimary === true && !link.isPrimary) await clearPrimary(tx, contactId);
      const values = {
        ...(patch.role !== undefined ? { role: cleanText(patch.role) ?? null } : {}),
        ...(patch.isPrimary !== undefined ? { isPrimary: patch.isPrimary } : {}),
        ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
        ...(patch.endDate !== undefined ? { endDate: patch.endDate } : {}),
      };
      if (Object.keys(values).length > 0) {
        await tx.update(contactOrganizations).set(values).where(eq(contactOrganizations.id, linkId));
      }
      const changed = diff(link, values);
      return { linkId, organization: { [contactId]: changed }, contact: { [organizationId]: changed } };
    },
  );
  return link!;
}

/** `DELETE /organizations/{id}/contacts/{linkId}`: the contact's oldest other link becomes primary. */
export async function removeOrganizationContact(
  ctx: ServiceContext,
  organizationId: string,
  linkId: string,
): Promise<void> {
  await linkWrite(
    ctx,
    organizationId,
    async (tx) => (await loadLink(ctx, tx, organizationId, linkId)).contactId,
    async (tx, contactId) => {
      const [link] = await tx
        .delete(contactOrganizations)
        .where(and(eq(contactOrganizations.id, linkId), eq(contactOrganizations.contactId, contactId)))
        .returning();
      if (!link) throw notFound("This link no longer exists");
      if (link.isPrimary) await promoteNext(tx, contactId);
      return {
        linkId: null,
        organization: [{ removed: contactId }, null],
        contact: [{ removed: organizationId }, null],
      };
    },
  );
}
