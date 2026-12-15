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
import { requireScope, type ServiceContext } from "../../core/context";
import { requireAccess, visibleWhere } from "../../access/records";
import { AppError, notFound, validationError } from "../../http/errors";
import { writeLink, type LinkChange } from "../contacts/links";
import { loadOrganizationRow, READ_SCOPE, requireWriter } from "./service";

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

async function requireContact(ctx: ServiceContext, db: DbOrTx, contactId: string) {
  try {
    await requireAccess(ctx, "contact", contactId, "read", db);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw validationError({ contactId: ["Choose a contact you can see"] });
  }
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

async function editLink(
  ctx: ServiceContext,
  organizationId: string,
  change: { kind: "add"; input: OrganizationContactInput } | Exclude<LinkChange, { kind: "add" }>,
): Promise<OrganizationContact | null> {
  requireWriter(ctx);
  requireScope(ctx, "contacts:read");
  return ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "organization", organizationId, "write", tx, true);
    let contactId: string;
    if (change.kind === "add") {
      contactId = change.input.contactId;
      await requireContact(ctx, tx, contactId);
    } else {
      contactId = (await loadLink(ctx, tx, organizationId, change.linkId)).contactId;
    }
    const { linkId } = await writeLink(
      tx,
      ctx,
      contactId,
      change.kind === "add" ? { kind: "add", input: { ...change.input, organizationId } } : change,
      "organization",
    );
    if (!linkId) return null;
    const [row] = await selectLinks(tx, eq(contactOrganizations.id, linkId));
    return presentLink(row!);
  });
}

export async function addOrganizationContact(
  ctx: ServiceContext,
  organizationId: string,
  input: OrganizationContactInput,
) {
  return (await editLink(ctx, organizationId, { kind: "add", input }))!;
}

export async function updateOrganizationContact(
  ctx: ServiceContext,
  organizationId: string,
  linkId: string,
  patch: OrganizationContactPatch,
) {
  return (await editLink(ctx, organizationId, { kind: "update", linkId, patch }))!;
}

export async function removeOrganizationContact(ctx: ServiceContext, organizationId: string, linkId: string) {
  await editLink(ctx, organizationId, { kind: "remove", linkId });
}
