import { roleAtLeast } from "@crm/shared/roles";
import { addressHash } from "../../core/crypto";
import { emailStatusFor, lockEmailAddress } from "../../email/suppression";
import { grantCreatorAccess } from "../../access/records";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Contact, ContactCreate, ContactPatch } from "@crm/shared/api/contacts";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import { contactOrganizations, contacts, teams, users } from "../../db/schema";
import {
  actorOf,
  createdByColumns,
  systemPrincipal,
  updatedByColumns,
  type Principal,
} from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { refreshSearchText } from "../../core/search-text";
import { assertFieldsWritable } from "../../access/fields";
import { requireAccess } from "../../access/records";
import { AppError, conflict, forbidden, notFound, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { loadCustomDefinitions } from "../../records/fields";
import { lockDefinitionsShared } from "../../records/locks";
import { readableBy } from "../../records/sql";
import { ensureTags } from "../../records/tags";
import {
  assertOwnerAndTeam,
  bulkRecords,
  deleteRecord,
  levelOnRecord,
  markDeleted,
  requireRecordWriter,
  restoreRecord,
  type RecordWriter,
} from "../../records/lifecycle";
import { contactType } from "../../records/types/contact";
import { notifyOwnerChange } from "../../core/notify";

/**
 * Contacts: create, read, change, delete and restore, and bulk actions. Every write runs in one transaction with its audit
 * entry, timeline entry and webhook event.
 */

export type ContactRow = typeof contacts.$inferSelect;
type ContactValues = Partial<typeof contacts.$inferInsert>;

const READ_SCOPE = "contacts:read" as const;

/** Core fields people and integrations write directly. */
const TEXT_FIELDS = [
  "firstName",
  "lastName",
  "salutation",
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
  "notes",
  "source",
] as const;

// ── Representation ───────────────────────────────────────────────────────

export function contactName(row: Pick<ContactRow, "firstName" | "lastName">): string {
  return [row.firstName, row.lastName].filter((part) => part && part.trim()).join(" ");
}

function actor(kind: string, id: string | null, label: string | null): Actor {
  return {
    kind: (ACTOR_KINDS as readonly string[]).includes(kind) ? (kind as ActorKind) : "unknown",
    id,
    label,
  };
}

type LinkRow = {
  link_id: string;
  organization_id: string;
  organization_name: string;
  role: string | null;
  is_primary: boolean;
  start_date: string | null;
  end_date: string | null;
};

/** Organization links of a contact; only organizations the principal can read. */
async function organizationLinks(db: DbOrTx, principal: Principal, contactId: string) {
  const result = await db.execute<LinkRow>(sql`
    select l.id as link_id, r.id as organization_id, r.name as organization_name, l.role,
      l.is_primary, l.start_date::text as start_date, l.end_date::text as end_date
    from contact_organizations l join organizations r on r.id = l.organization_id
    where l.contact_id = ${contactId}::uuid and r.deleted_at is null and ${readableBy({ principal }, "organization")}
    order by l.is_primary desc, l.created_at, r.id`);
  return result.rows.map((row) => ({
    linkId: row.link_id,
    organization: { id: row.organization_id, label: row.organization_name },
    role: row.role,
    isPrimary: row.is_primary,
    startDate: row.start_date,
    endDate: row.end_date,
  }));
}

async function principalRef(db: DbOrTx, kind: "user" | "team", id: string | null) {
  if (!id) return null;
  const table = kind === "user" ? users : teams;
  const [row] = await db.select({ id: table.id, label: table.name }).from(table).where(eq(table.id, id));
  return row ?? null;
}

/** The API representation of a contact for a principal holding `access`. */
export async function presentContact(
  db: DbOrTx,
  principal: Principal,
  row: ContactRow,
  access: AccessLevel,
): Promise<Contact> {
  return {
    id: row.id,
    version: row.version,
    access,
    owner: await principalRef(db, "user", row.ownerId),
    team: await principalRef(db, "team", row.teamId),
    tags: row.tags,
    customFields: row.customFields,
    createdBy: actor(row.createdByKind, row.createdById, row.createdByLabel),
    updatedBy: actor(row.updatedByKind, row.updatedById, row.updatedByLabel),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    name: contactName(row),
    firstName: row.firstName,
    lastName: row.lastName,
    salutation: row.salutation,
    email: row.email,
    additionalEmails: row.additionalEmails,
    phone: row.phone,
    mobile: row.mobile,
    jobTitle: row.jobTitle,
    addressStreet: row.addressStreet,
    addressPostalCode: row.addressPostalCode,
    addressCity: row.addressCity,
    addressRegion: row.addressRegion,
    addressCountry: row.addressCountry,
    website: row.website,
    linkedinUrl: row.linkedinUrl,
    avatarUrl: row.avatarUrl,
    birthday: row.birthday,
    notes: row.notes,
    source: row.source,
    autoCreated: row.autoCreated,
    emailStatus: row.emailStatus,
    organizations: await organizationLinks(db, principal, row.id),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

/** The representation webhooks carry: everything, as the system sees it. */
export async function eventRepresentation(db: DbOrTx, row: ContactRow): Promise<Contact> {
  return presentContact(db, systemPrincipal(), row, "manage");
}

export async function loadContactRow(
  db: DbOrTx,
  id: string,
  options: { includeDeleted?: boolean; forUpdate?: boolean } = {},
): Promise<ContactRow> {
  const query = db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), options.includeDeleted ? undefined : isNull(contacts.deletedAt)));
  const [row] = options.forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row;
}

/** `GET /contacts/{id}`. Administrators can also read deleted contacts. */
export async function getContact(ctx: ServiceContext, id: string): Promise<Contact> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadContactRow(ctx.db, id, { includeDeleted: roleAtLeast(ctx.principal.role, "admin") });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "contact", id, "read");
  return presentContact(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

const requireWriter = (ctx: ServiceContext) => requireRecordWriter(ctx, "contact");

const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

function cleanEmails(primary: string | null | undefined, additional: string[]): string[] {
  const seen = new Set<string>(primary ? [primary] : []);
  const result: string[] = [];
  for (const email of additional.map((value) => value.trim().toLowerCase()).filter(Boolean)) {
    if (seen.has(email)) continue;
    seen.add(email);
    result.push(email);
  }
  return result;
}

/** Core values present in the input, normalized (trimmed, emails lowercase). */
function coreValues(input: ContactCreate | ContactPatch): ContactValues {
  const values: ContactValues = {};
  for (const key of TEXT_FIELDS) {
    const value = cleanText(input[key]);
    if (value !== undefined) values[key] = value;
  }
  if (input.email !== undefined)
    values.email = input.email === null ? null : input.email.trim().toLowerCase();
  if (input.additionalEmails !== undefined) values.additionalEmails = input.additionalEmails;
  if (input.birthday !== undefined) values.birthday = input.birthday;
  if (input.ownerId !== undefined) values.ownerId = input.ownerId;
  if (input.teamId !== undefined) values.teamId = input.teamId;
  return values;
}

function assertHasName(firstName: string | null | undefined, lastName: string | null | undefined) {
  if (!firstName?.trim() && !lastName?.trim()) {
    throw validationError({
      firstName: ["Enter a first or last name"],
      lastName: ["Enter a first or last name"],
    });
  }
}

/** Serializes writes that claim the same addresses (shared with contact intake). */
async function lockEmails(db: DbOrTx, emails: string[]) {
  for (const email of [...new Set(emails)].sort()) {
    await lockEmailAddress(db, addressHash(email));
  }
}

/**
 * Email addresses are unique among active contacts, primary and additional
 * addresses alike. Throws 409 with a field error naming the address.
 */
export async function assertEmailsFree(
  db: DbOrTx,
  primary: string | null | undefined,
  additional: string[],
  exceptIds: string[],
) {
  const all = [...(primary ? [primary] : []), ...additional];
  if (all.length === 0) return;
  await lockEmails(db, all);
  const rows = await db
    .select({ email: contacts.email, additionalEmails: contacts.additionalEmails })
    .from(contacts)
    .where(
      and(
        isNull(contacts.deletedAt),
        exceptIds.length > 0 ? sql`${contacts.id} <> all(${sql.param(exceptIds)}::uuid[])` : undefined,
        sql`(${contacts.email} = any(${sql.param(all)}::text[]) or ${contacts.additionalEmails} && ${sql.param(all)}::text[])`,
      ),
    );
  const taken = new Set(rows.flatMap((row) => [row.email, ...row.additionalEmails]));
  const fields: Record<string, string[]> = {};
  if (primary && taken.has(primary)) fields.email = [`Another contact uses ${primary}`];
  const additionalTaken = additional.filter((email) => taken.has(email));
  if (additionalTaken.length > 0)
    fields.additionalEmails = [`Another contact uses ${additionalTaken.join(", ")}`];
  if (Object.keys(fields).length > 0) {
    throw new AppError(409, "conflict", Object.values(fields)[0]![0]!, fields);
  }
}

const isEmptyValue = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Audit and webhook snapshot of the stored fields. */
export function snapshot(row: ContactRow): Record<string, unknown> {
  const { searchText: _searchText, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => !isEmptyValue(value)));
}

// ── Create ───────────────────────────────────────────────────────────────

/** `POST /contacts`. */
export async function createContact(
  ctx: ServiceContext,
  input: ContactCreate,
  db: DbOrTx = ctx.db,
): Promise<Contact> {
  requireWriter(ctx);
  const values = coreValues(input);
  assertHasName(values.firstName, values.lastName);
  if (values.ownerId === undefined && ctx.principal.kind === "user") values.ownerId = ctx.principal.id;
  const actorNow = actorOf(ctx.principal);
  const row = await db.transaction(async (tx) => {
    await lockDefinitionsShared(tx, "contact");
    const definitions = await loadCustomDefinitions(tx, "contact");
    const custom = applyCustomValues(definitions, input.customFields, {}, "create");
    const written = [
      ...Object.keys(values).filter(
        (key) =>
          !isEmptyValue(values[key as keyof ContactValues]) &&
          !(key === "ownerId" && input.ownerId === undefined),
      ),
      ...(input.tags?.length ? ["tags"] : []),
      ...(input.organizations?.length ? ["organizationId"] : []),
      ...Object.keys(custom.changes),
    ];
    await assertFieldsWritable(tx, ctx.principal, "contact", written);
    const additional = cleanEmails(values.email, values.additionalEmails ?? []);
    await assertEmailsFree(tx, values.email, additional, []);
    await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    const links = await checkNewLinks(ctx, tx, input.organizations ?? []);
    const [created] = await tx
      .insert(contacts)
      .values({
        ...values,
        additionalEmails: additional,
        tags: await ensureTags(tx, input.tags ?? []),
        customFields: custom.values,
        emailStatus: await emailStatusFor(tx, values.email, additional),
        ...createdByColumns(actorNow),
      })
      .returning();
    if (links.length > 0) {
      await tx
        .insert(contactOrganizations)
        .values(links.map((link) => ({ ...link, contactId: created!.id })));
    }
    await refreshSearchText(tx, "contact", [created!.id]);
    await grantCreatorAccess(tx, ctx, "contact", created!.id);
    await addActivity(tx, {
      entityType: "contact",
      entityId: created!.id,
      type: "system",
      title: "Contact created",
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "create",
      entityType: "contact",
      entityId: created!.id,
      changes: snapshot(created!),
    });
    await notifyOwnerChange(tx, ctx, {
      entityType: "contact",
      entityId: created!.id,
      title: contactName(created!),
      previousOwnerId: null,
      newOwnerId: created!.ownerId,
    });
    await emitEvent(tx, "contact.created", await eventRepresentation(tx, created!));
    return created!;
  });
  const level = await levelOnRecord(db, ctx.principal, "contact", row);
  return presentContact(db, ctx.principal, row, level ?? "read");
}

/** Organizations of a new contact: readable, unique, one primary (the first when none is marked). */
async function checkNewLinks(
  ctx: ServiceContext,
  db: DbOrTx,
  links: NonNullable<ContactCreate["organizations"]>,
) {
  const unique = links.filter(
    (link, index) =>
      links.findIndex((other) => other.organizationId.toLowerCase() === link.organizationId.toLowerCase()) ===
      index,
  );
  for (const link of unique) await requireOrganization(ctx, db, link.organizationId);
  const primaryIndex = Math.max(
    0,
    unique.findIndex((link) => link.isPrimary),
  );
  return unique.map((link, index) => ({
    organizationId: link.organizationId,
    role: cleanText(link.role) ?? null,
    isPrimary: index === primaryIndex,
  }));
}

export async function requireOrganization(ctx: ServiceContext, db: DbOrTx, organizationId: string) {
  try {
    await requireAccess(ctx, "organization", organizationId, "read", db, true);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw validationError({ organizations: ["Choose an organization you can see"] });
  }
}

// ── Update ───────────────────────────────────────────────────────────────

function staleVersion() {
  return conflict("This contact was changed by someone else. Reload it and try again.");
}

/** `PATCH /contacts/{id}`: changes the fields present in the patch. */
export async function updateContact(ctx: ServiceContext, id: string, patch: ContactPatch): Promise<Contact> {
  requireWriter(ctx);
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "contact", id, "write", tx);
    await lockDefinitionsShared(tx, "contact");
    const current = await loadContactRow(tx, id, { forUpdate: true });
    if (patch.version !== undefined && patch.version !== current.version) throw staleVersion();
    const values = coreValues(patch);
    if (values.additionalEmails !== undefined || values.email !== undefined) {
      values.additionalEmails = cleanEmails(
        values.email !== undefined ? values.email : current.email,
        values.additionalEmails ?? current.additionalEmails,
      );
    }
    if (patch.tags !== undefined) values.tags = await ensureTags(tx, patch.tags);
    const definitions = await loadCustomDefinitions(tx, "contact");
    const custom = applyCustomValues(definitions, patch.customFields, current.customFields, "update");
    const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
    Object.assign(changes, custom.changes);
    if (Object.keys(custom.changes).length) values.customFields = custom.values;
    if (Object.keys(changes).length === 0) return current;
    if ((changes.ownerId || changes.teamId) && !levelAtLeast(level, "manage")) {
      throw forbidden("Only people who manage this contact can change its owner or team");
    }
    await assertFieldsWritable(tx, ctx.principal, "contact", Object.keys(changes));
    assertHasName(
      values.firstName !== undefined ? values.firstName : current.firstName,
      values.lastName !== undefined ? values.lastName : current.lastName,
    );
    if (changes.email || changes.additionalEmails) {
      const primary = values.email !== undefined ? values.email : current.email;
      const additional = values.additionalEmails ?? current.additionalEmails;
      await assertEmailsFree(tx, changes.email ? primary : null, changes.additionalEmails ? additional : [], [
        id,
      ]);
      const status = await emailStatusFor(tx, primary, additional);
      if (status !== current.emailStatus) {
        values.emailStatus = status;
        values.emailStatusChangedAt = new Date();
        changes.emailStatus = [current.emailStatus, status];
      }
    }
    if (changes.ownerId || changes.teamId) await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    const [updated] = await tx
      .update(contacts)
      .set({
        ...values,
        version: current.version + 1,
        ...updatedByColumns(actorNow),
      })
      .where(eq(contacts.id, id))
      .returning();
    await refreshSearchText(tx, "contact", [id]);
    await audit(tx, ctx, { action: "update", entityType: "contact", entityId: id, changes });
    await notifyOwnerChange(tx, ctx, {
      entityType: "contact",
      entityId: id,
      title: contactName(updated!),
      previousOwnerId: current.ownerId,
      newOwnerId: updated!.ownerId,
    });
    await emitEvent(tx, "contact.updated", await eventRepresentation(tx, updated!));
    return updated!;
  });
  // A new owner or team can change what the principal holds.
  const after = await levelOnRecord(ctx.db, ctx.principal, "contact", row);
  return presentContact(ctx.db, ctx.principal, row, after ?? "read");
}

// ── Delete, restore and bulk (records/lifecycle.ts) ──────────────────────

const contactWriter: RecordWriter<ContactRow> = {
  definition: contactType,
  lock: (db, id, options) => loadContactRow(db, id, { ...options, forUpdate: true }),
  representation: eventRepresentation,
  title: contactName,
  // 409 when another contact took its address meanwhile.
  async beforeRestore(tx, row) {
    await assertEmailsFree(tx, row.email, row.additionalEmails, [row.id]);
    const status = await emailStatusFor(tx, row.email, row.additionalEmails);
    if (status === row.emailStatus) return;
    return {
      values: { emailStatus: status, emailStatusChangedAt: new Date() },
      changes: { emailStatus: [row.emailStatus, status] },
    };
  },
};

/** `DELETE /contacts/{id}`: soft delete (manage access). */
export function deleteContact(ctx: ServiceContext, id: string): Promise<void> {
  return deleteRecord(ctx, contactWriter, id);
}

/** Soft-deletes an active contact with its audit entry, without a webhook (merge); returns the deleted row. */
export function softDelete(
  tx: DbOrTx,
  ctx: ServiceContext,
  id: string,
  extra: Record<string, unknown> = {},
): Promise<ContactRow> {
  return markDeleted(tx, ctx, contactWriter, id, extra);
}

/**
 * `POST /contacts/{id}/restore`: brings a deleted contact back (manage
 * access on the deleted record). 409 when another contact took its address.
 */
export async function restoreContact(ctx: ServiceContext, id: string): Promise<Contact> {
  const row = await restoreRecord(ctx, contactWriter, id);
  return presentContact(ctx.db, ctx.principal, row, "manage");
}

/**
 * `POST /contacts/bulk`: tags need write access, owner, team and delete need
 * manage access. Contacts without that access are skipped.
 */
export function bulkContacts(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
  return bulkRecords(ctx, contactWriter, input);
}
