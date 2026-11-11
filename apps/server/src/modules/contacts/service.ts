import { emailStatusFor } from "../../email/suppression";
import { grantCreatorAccess } from "../../access/records";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import type {
  Contact,
  ContactCreate,
  ContactOrganizationInput,
  ContactPatch,
  contactOrganizationPatchSchema,
} from "@crm/shared/api/contacts";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import { ACTOR_KINDS, type Actor, type ActorKind } from "@crm/shared/attribution";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import type { z } from "zod";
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
import { filterAccessible, loadGrants, requireAccess } from "../../access/records";
import { levelFor, roleAllows } from "../../access/rule";
import { AppError, conflict, forbidden, notFound, validationError } from "../../http/errors";
import { applyCustomValues } from "../../records/custom-values";
import { customKeyOf, loadCustomDefinitions } from "../../records/fields";
import { lockDefinitionsShared } from "../../records/locks";
import { readableBy } from "../../records/sql";
import { ensureTags } from "../../records/tags";
import { notifyOwnerChange } from "../notifications/notify";

/**
 * Contacts: create, read, change, delete and restore, bulk actions and
 * organization links. Every write runs in one transaction with its audit
 * entry, timeline entry and webhook event.
 */

export type ContactRow = typeof contacts.$inferSelect;
type ContactValues = Partial<typeof contacts.$inferInsert>;
export type ContactOrganizationPatch = z.infer<typeof contactOrganizationPatchSchema>;

const WRITE_SCOPE = "contacts:write" as const;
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

/** The access level on a contact, deleted ones included (for restore and administrators). */
async function levelOnAnyContact(
  db: DbOrTx,
  principal: Principal,
  row: ContactRow,
): Promise<AccessLevel | null> {
  return levelFor(principal, {
    ownerId: row.ownerId,
    teamId: row.teamId,
    grants: await loadGrants(db, "contact", row.id),
  });
}

/** `GET /contacts/{id}`. Administrators can also read deleted contacts. */
export async function getContact(ctx: ServiceContext, id: string): Promise<Contact> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadContactRow(ctx.db, id, { includeDeleted: ctx.principal.role === "admin" });
  const level = row.deletedAt ? "manage" : await requireAccess(ctx, "contact", id, "read");
  return presentContact(ctx.db, ctx.principal, row, level);
}

// ── Validation ───────────────────────────────────────────────────────────

function requireWriter(ctx: ServiceContext) {
  requireScope(ctx, WRITE_SCOPE);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change records");
}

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
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`contact-intake:${email}`}))`);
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

async function assertOwnerAndTeam(
  db: DbOrTx,
  ownerId: string | null | undefined,
  teamId: string | null | undefined,
) {
  const fields: Record<string, string[]> = {};
  if (ownerId) {
    const [owner] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, ownerId), eq(users.isActive, true)));
    if (!owner) fields.ownerId = ["Choose an active user"];
  }
  if (teamId) {
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, teamId), isNull(teams.archivedAt)));
    if (!team) fields.teamId = ["Choose a team that is not archived"];
  }
  if (Object.keys(fields).length > 0) throw validationError(fields);
}

const isEmptyValue = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Audit and webhook snapshot of the stored fields. */
function snapshot(row: ContactRow): Record<string, unknown> {
  const { searchText: _searchText, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => !isEmptyValue(value)));
}

/** Bumps the version and attribution after a change that is not a column update (links). */
async function touch(db: DbOrTx, ctx: ServiceContext, id: string): Promise<ContactRow> {
  const [row] = await db
    .update(contacts)
    .set({ version: sql`${contacts.version} + 1`, ...updatedByColumns(actorOf(ctx.principal)) })
    .where(eq(contacts.id, id))
    .returning();
  return row!;
}

// ── Create ───────────────────────────────────────────────────────────────

/** `POST /contacts`. */
export async function createContact(ctx: ServiceContext, input: ContactCreate): Promise<Contact> {
  requireWriter(ctx);
  const values = coreValues(input);
  assertHasName(values.firstName, values.lastName);
  if (values.ownerId === undefined && ctx.principal.kind === "user") values.ownerId = ctx.principal.id;
  const actorNow = actorOf(ctx.principal);
  const row = await ctx.db.transaction(async (tx) => {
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
      ...custom.changed,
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
        emailStatus: await emailStatusFor(tx, values.email),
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
  const level = await levelOnAnyContact(ctx.db, ctx.principal, row);
  return presentContact(ctx.db, ctx.principal, row, level ?? "read");
}

/** Organizations of a new contact: readable, unique, one primary (the first when none is marked). */
async function checkNewLinks(
  ctx: ServiceContext,
  db: DbOrTx,
  links: NonNullable<ContactCreate["organizations"]>,
) {
  const unique = links.filter(
    (link, index) => links.findIndex((other) => other.organizationId === link.organizationId) === index,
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

async function requireOrganization(ctx: ServiceContext, db: DbOrTx, organizationId: string) {
  try {
    await requireAccess(ctx, "organization", organizationId, "read", db);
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
    const coreChanged = Object.keys(changes);
    for (const fieldKey of custom.changed) {
      const key = customKeyOf(fieldKey)!;
      changes[fieldKey] = [current.customFields[key] ?? null, custom.values[key] ?? null];
    }
    if (custom.changed.length > 0) values.customFields = custom.values;
    if (Object.keys(changes).length === 0) return current;
    if ((changes.ownerId || changes.teamId) && !levelAtLeast(level, "manage")) {
      throw forbidden("Only people who manage this contact can change its owner or team");
    }
    await assertFieldsWritable(tx, ctx.principal, "contact", [...coreChanged, ...custom.changed]);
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
    }
    if (changes.ownerId || changes.teamId) await assertOwnerAndTeam(tx, values.ownerId, values.teamId);
    const [updated] = await tx
      .update(contacts)
      .set({
        ...values,
        ...(changes.email
          ? { emailStatus: await emailStatusFor(tx, values.email), emailStatusChangedAt: new Date() }
          : {}),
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
  const after = await levelOnAnyContact(ctx.db, ctx.principal, row);
  return presentContact(ctx.db, ctx.principal, row, after ?? "read");
}

// ── Delete and restore ───────────────────────────────────────────────────

/** `DELETE /contacts/{id}`: soft delete (manage access). */
export async function deleteContact(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "contact", id, "manage", tx);
    await deleteWithEvent(tx, ctx, id);
  });
}

/** Soft-deletes an active contact with its audit entry; returns the deleted row. */
export async function softDelete(
  tx: DbOrTx,
  ctx: ServiceContext,
  id: string,
  extra: Record<string, unknown> = {},
): Promise<ContactRow> {
  const [row] = await tx
    .update(contacts)
    .set({
      deletedAt: new Date(),
      version: sql`${contacts.version} + 1`,
      ...updatedByColumns(actorOf(ctx.principal)),
    })
    .where(and(eq(contacts.id, id), isNull(contacts.deletedAt)))
    .returning();
  if (!row) throw notFound();
  await audit(tx, ctx, { action: "delete", entityType: "contact", entityId: id, changes: extra });
  return row;
}

export async function deleteWithEvent(tx: DbOrTx, ctx: ServiceContext, id: string) {
  const row = await softDelete(tx, ctx, id);
  await emitEvent(tx, "contact.deleted", await eventRepresentation(tx, row));
}

/**
 * `POST /contacts/{id}/restore`: brings a deleted contact back (manage
 * access on the deleted record). 409 when another contact took its address.
 */
export async function restoreContact(ctx: ServiceContext, id: string): Promise<Contact> {
  requireWriter(ctx);
  const row = await ctx.db.transaction(async (tx) => {
    const current = await loadContactRow(tx, id, { includeDeleted: true, forUpdate: true });
    const level = await levelOnAnyContact(tx, ctx.principal, current);
    if (!level) throw notFound();
    if (!levelAtLeast(level, "manage")) throw forbidden();
    if (!current.deletedAt) return current;
    await assertEmailsFree(tx, current.email, current.additionalEmails, [id]);
    const [restored] = await tx
      .update(contacts)
      .set({ deletedAt: null, version: current.version + 1, ...updatedByColumns(actorOf(ctx.principal)) })
      .where(eq(contacts.id, id))
      .returning();
    await refreshSearchText(tx, "contact", [id]);
    await audit(tx, ctx, { action: "restore", entityType: "contact", entityId: id });
    await emitEvent(tx, "contact.updated", await eventRepresentation(tx, restored!));
    return restored!;
  });
  return presentContact(ctx.db, ctx.principal, row, "manage");
}

// ── Bulk ─────────────────────────────────────────────────────────────────

/**
 * `POST /contacts/bulk`: tags need write access, owner, team and delete need
 * manage access. Contacts without that access are skipped.
 */
export async function bulkContacts(ctx: ServiceContext, input: BulkAction): Promise<BulkResult> {
  requireWriter(ctx);
  const ids = [...new Set(input.ids)];
  const action = input.action;
  const needs: AccessLevel = action.type === "add_tags" || action.type === "remove_tags" ? "write" : "manage";
  const fieldKey =
    action.type === "set_owner"
      ? "ownerId"
      : action.type === "set_team"
        ? "teamId"
        : action.type === "delete"
          ? null
          : "tags";
  if (fieldKey) await assertFieldsWritable(ctx.db, ctx.principal, "contact", [fieldKey]);
  const allowed = await filterAccessible(ctx, "contact", ids, needs);
  const actorNow = actorOf(ctx.principal);
  let updated = 0;
  await ctx.db.transaction(async (tx) => {
    if (action.type === "set_owner") await assertOwnerAndTeam(tx, action.ownerId, undefined);
    if (action.type === "set_team") await assertOwnerAndTeam(tx, undefined, action.teamId);
    const tagNames = action.type === "add_tags" ? await ensureTags(tx, action.tags) : [];
    for (const id of ids) {
      if (!allowed.has(id)) continue;
      if (action.type === "delete") {
        await deleteWithEvent(tx, ctx, id);
        updated++;
        continue;
      }
      const current = await loadContactRow(tx, id, { forUpdate: true });
      const values: ContactValues = {};
      if (action.type === "add_tags") {
        const lower = new Set(current.tags.map((tag) => tag.toLowerCase()));
        values.tags = [...current.tags, ...tagNames.filter((tag) => !lower.has(tag.toLowerCase()))];
      } else if (action.type === "remove_tags") {
        const remove = new Set(action.tags.map((tag) => tag.trim().toLowerCase()));
        values.tags = current.tags.filter((tag) => !remove.has(tag.toLowerCase()));
      } else if (action.type === "set_owner") {
        values.ownerId = action.ownerId;
      } else {
        values.teamId = action.teamId;
      }
      const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
      updated++;
      if (Object.keys(changes).length === 0) continue;
      const [row] = await tx
        .update(contacts)
        .set({ ...values, version: current.version + 1, ...updatedByColumns(actorNow) })
        .where(eq(contacts.id, id))
        .returning();
      await audit(tx, ctx, {
        action: "update",
        entityType: "contact",
        entityId: id,
        changes: { ...changes, bulk: true },
      });
      await notifyOwnerChange(tx, ctx, {
        entityType: "contact",
        entityId: id,
        title: contactName(row!),
        previousOwnerId: current.ownerId,
        newOwnerId: row!.ownerId,
      });
      await emitEvent(tx, "contact.updated", await eventRepresentation(tx, row!));
    }
  });
  return { updated, skipped: ids.filter((id) => !allowed.has(id)) };
}

// ── Organization links ───────────────────────────────────────────────────

async function linkWrite(
  ctx: ServiceContext,
  contactId: string,
  work: (tx: DbOrTx) => Promise<Record<string, unknown>>,
): Promise<Contact> {
  requireWriter(ctx);
  const { row, level } = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "contact", contactId, "write", tx);
    await assertFieldsWritable(tx, ctx.principal, "contact", ["organizationId"]);
    await loadContactRow(tx, contactId, { forUpdate: true });
    const changes = await work(tx);
    const row = await touch(tx, ctx, contactId);
    await audit(tx, ctx, { action: "update", entityType: "contact", entityId: contactId, changes });
    await emitEvent(tx, "contact.updated", await eventRepresentation(tx, row));
    return { row, level };
  });
  return presentContact(ctx.db, ctx.principal, row, level);
}

function checkDates(start: string | null | undefined, end: string | null | undefined) {
  if (start && end && start > end)
    throw validationError({ endDate: ["The end date is before the start date"] });
}

async function clearPrimary(tx: DbOrTx, contactId: string) {
  await tx
    .update(contactOrganizations)
    .set({ isPrimary: false })
    .where(and(eq(contactOrganizations.contactId, contactId), eq(contactOrganizations.isPrimary, true)));
}

async function hasLinks(tx: DbOrTx, contactId: string, exceptLinkId?: string) {
  const rows = await tx
    .select({ id: contactOrganizations.id })
    .from(contactOrganizations)
    .where(
      and(
        eq(contactOrganizations.contactId, contactId),
        exceptLinkId ? ne(contactOrganizations.id, exceptLinkId) : undefined,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** `POST /contacts/{id}/organizations`: the first link becomes primary. */
export async function addOrganizationLink(
  ctx: ServiceContext,
  contactId: string,
  input: ContactOrganizationInput,
): Promise<Contact> {
  checkDates(input.startDate, input.endDate);
  return linkWrite(ctx, contactId, async (tx) => {
    await requireOrganization(ctx, tx, input.organizationId);
    const [existing] = await tx
      .select({ id: contactOrganizations.id })
      .from(contactOrganizations)
      .where(
        and(
          eq(contactOrganizations.contactId, contactId),
          eq(contactOrganizations.organizationId, input.organizationId),
        ),
      );
    if (existing) throw conflict("This contact is already linked to the organization");
    const primary = input.isPrimary ?? !(await hasLinks(tx, contactId));
    if (primary) await clearPrimary(tx, contactId);
    await tx.insert(contactOrganizations).values({
      contactId,
      organizationId: input.organizationId,
      role: cleanText(input.role) ?? null,
      isPrimary: primary,
      startDate: input.startDate ?? null,
      endDate: input.endDate ?? null,
    });
    return { organizations: [null, { added: input.organizationId, isPrimary: primary }] };
  });
}

async function loadLink(tx: DbOrTx, contactId: string, linkId: string) {
  const [link] = await tx
    .select()
    .from(contactOrganizations)
    .where(and(eq(contactOrganizations.id, linkId), eq(contactOrganizations.contactId, contactId)));
  if (!link) throw notFound("This link no longer exists");
  return link;
}

/** `PATCH /contacts/{id}/organizations/{linkId}`: role, dates, primary. */
export async function updateOrganizationLink(
  ctx: ServiceContext,
  contactId: string,
  linkId: string,
  patch: ContactOrganizationPatch,
): Promise<Contact> {
  return linkWrite(ctx, contactId, async (tx) => {
    const link = await loadLink(tx, contactId, linkId);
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
    return { [`organizations.${link.organizationId}`]: diff(link, values) };
  });
}

/** `DELETE /contacts/{id}/organizations/{linkId}`: the oldest other link becomes primary. */
export async function removeOrganizationLink(
  ctx: ServiceContext,
  contactId: string,
  linkId: string,
): Promise<Contact> {
  return linkWrite(ctx, contactId, async (tx) => {
    const link = await loadLink(tx, contactId, linkId);
    await tx.delete(contactOrganizations).where(eq(contactOrganizations.id, linkId));
    if (link.isPrimary) {
      const [next] = await tx
        .select({ id: contactOrganizations.id })
        .from(contactOrganizations)
        .where(eq(contactOrganizations.contactId, contactId))
        .orderBy(asc(contactOrganizations.createdAt), asc(contactOrganizations.id))
        .limit(1);
      if (next)
        await tx
          .update(contactOrganizations)
          .set({ isPrimary: true })
          .where(eq(contactOrganizations.id, next.id));
    }
    return { organizations: [{ removed: link.organizationId }, null] };
  });
}
