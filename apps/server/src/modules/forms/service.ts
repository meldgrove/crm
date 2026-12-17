import { roleAtLeast } from "@crm/shared/roles";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  MAPPING_ISSUE_MESSAGES,
  contactMappingIssues,
  type Form,
  type FormContactMode,
  type FormCreate,
  type FormList,
  type FormListQuery,
  type FormPatch,
  type FormSummary,
  type formCreateSchema,
} from "@crm/shared/api/forms";
import type { CustomFieldType } from "@crm/shared/custom-fields";
import { isLocale } from "@crm/shared/locales";
import type { z } from "zod";
import type { DbOrTx } from "../../db/client";
import { formSubmissions, forms, objectGrants, teams, users } from "../../db/schema";
import { requireRole, requireScope, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { searchCondition } from "../../core/search-text";
import { grantCreatorAccess, requireAccess, visibleWhere } from "../../access/records";
import { fieldWriteChecker } from "../../access/fields";
import { levelFor, roleAllows, type Grant } from "../../access/rule";
import { conflict, fieldError, forbidden, notFound, validationError } from "../../http/errors";
import { loadCustomDefinitions } from "../../records/fields";
import { cleanTagNames } from "../../records/tags";
import { config } from "../../config";
import { notifyOwnerChange } from "../../core/notify";
import {
  activeFields,
  mergeFields,
  presentField,
  slugify,
  toInput,
  uniqueName,
  type StoredField,
} from "./fields";

/**
 * Forms: create, read, change, publish, close, reopen, duplicate and delete.
 * Access follows the sharing rule for `form`: owner, team and grants. Read
 * access covers the form and its submissions; write access edits and
 * publishes; manage access deletes, changes owner and team, and deletes
 * submissions. Every write runs in one transaction with its audit entry.
 */

export type FormRow = typeof forms.$inferSelect;
type CreateInput = z.output<typeof formCreateSchema>;

export const READ_SCOPE = "forms:read" as const;
export const WRITE_SCOPE = "forms:write" as const;

/** The public page of a form. */
export function publicFormUrl(slug: string): string {
  return `${config().publicUrl}/public/forms/${slug}`;
}

// ── Representation ───────────────────────────────────────────────────────

async function grantsFor(db: DbOrTx, ids: string[]): Promise<Map<string, Grant[]>> {
  const result = new Map<string, Grant[]>();
  if (ids.length === 0) return result;
  const rows = await db
    .select({
      entityId: objectGrants.entityId,
      principalType: objectGrants.principalType,
      principalId: objectGrants.principalId,
      level: objectGrants.level,
    })
    .from(objectGrants)
    .where(and(eq(objectGrants.entityType, "form"), inArray(objectGrants.entityId, ids)));
  for (const row of rows) result.set(row.entityId, [...(result.get(row.entityId) ?? []), row]);
  return result;
}

type Stats = { count: number; last: Date | null };

async function statsFor(db: DbOrTx, ids: string[]): Promise<Map<string, Stats>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      formId: formSubmissions.formId,
      count: sql<number>`count(*)::int`,
      last: sql<string | null>`max(${formSubmissions.createdAt})`,
    })
    .from(formSubmissions)
    .where(inArray(formSubmissions.formId, ids))
    .groupBy(formSubmissions.formId);
  return new Map(
    rows.map((row) => [row.formId, { count: row.count, last: row.last ? new Date(row.last) : null }]),
  );
}

async function namesOf(db: DbOrTx, table: typeof users | typeof teams, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: table.id, name: table.name })
    .from(table)
    .where(inArray(table.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

async function presentRows(ctx: ServiceContext, rows: FormRow[]): Promise<FormSummary[]> {
  const ids = rows.map((row) => row.id);
  const [owners, teamNames, grants, stats] = await Promise.all([
    namesOf(
      ctx.db,
      users,
      rows.map((row) => row.ownerId),
    ),
    namesOf(
      ctx.db,
      teams,
      rows.map((row) => row.teamId),
    ),
    grantsFor(ctx.db, ids),
    statsFor(ctx.db, ids),
  ]);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    slug: row.slug,
    status: row.status,
    locale: isLocale(row.locale) ? row.locale : "en",
    contactMode: row.contactMode,
    captcha: row.captcha,
    owner: row.ownerId ? { id: row.ownerId, label: owners.get(row.ownerId) ?? "" } : null,
    team: row.teamId ? { id: row.teamId, label: teamNames.get(row.teamId) ?? "" } : null,
    access:
      levelFor(ctx.principal, {
        ownerId: row.ownerId,
        teamId: row.teamId,
        grants: grants.get(row.id) ?? [],
      }) ?? "read",
    submissionCount: stats.get(row.id)?.count ?? 0,
    lastSubmissionAt: stats.get(row.id)?.last?.toISOString() ?? null,
    publicUrl: publicFormUrl(row.slug),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

async function present(ctx: ServiceContext, row: FormRow): Promise<Form> {
  const [summary] = await presentRows(ctx, [row]);
  return {
    ...summary!,
    fields: activeFields(row.fields).map(presentField),
    removedFields: row.fields.filter((field) => field.removed).map(presentField),
    contactMapping: row.contactMapping,
    contactTags: row.contactTags,
    successMessage: row.successMessage,
  };
}

export async function loadFormRow(db: DbOrTx, id: string, forUpdate = false): Promise<FormRow> {
  const query = db
    .select()
    .from(forms)
    .where(and(eq(forms.id, id), isNull(forms.deletedAt)));
  const [row] = forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row;
}

// ── Reads ────────────────────────────────────────────────────────────────

/** `GET /forms`: forms the principal can read, recently changed first. */
export async function listForms(ctx: ServiceContext, query: FormListQuery): Promise<FormList> {
  requireScope(ctx, READ_SCOPE);
  const conditions = [visibleWhere(ctx, "form", "read")];
  if (query.status) conditions.push(eq(forms.status, query.status));
  const search = query.q
    ? searchCondition(sql`crm_fold(${forms.title} || ' ' || ${forms.slug})`, query.q)
    : undefined;
  if (search) conditions.push(search);
  const where = and(...conditions);
  const [total] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(forms)
    .where(where);
  const rows = await ctx.db
    .select()
    .from(forms)
    .where(where)
    .orderBy(desc(forms.updatedAt), desc(forms.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: await presentRows(ctx, rows),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** `GET /forms/{id}`. */
export async function getForm(ctx: ServiceContext, id: string): Promise<Form> {
  requireScope(ctx, READ_SCOPE);
  await requireAccess(ctx, "form", id, "read");
  return present(ctx, await loadFormRow(ctx.db, id));
}

// ── Validation ───────────────────────────────────────────────────────────

function requireWriter(ctx: ServiceContext) {
  requireScope(ctx, WRITE_SCOPE);
  if (!roleAllows(ctx.principal.role, "write")) throw forbidden("Viewers can't change forms");
}

async function assertOwner(db: DbOrTx, ownerId: string | null | undefined) {
  if (!ownerId) return;
  const [owner] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, ownerId), eq(users.isActive, true)));
  if (!owner) throw fieldError("ownerId", "Choose an active user");
}

/** Members may file forms under their own teams; managers and administrators under any team. */
async function assertTeam(db: DbOrTx, ctx: ServiceContext, teamId: string | null | undefined) {
  if (!teamId) return;
  const [team] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.id, teamId), isNull(teams.archivedAt)));
  const principal = ctx.principal;
  const allowed =
    team &&
    (principal.kind === "system" ||
      roleAtLeast(principal.role, "admin") ||
      principal.role === "manager" ||
      (principal.kind === "user" && principal.teamIds.includes(teamId)));
  if (!allowed) throw fieldError("teamId", "Choose one of your teams");
}

/** Types of the active contact custom fields, by key. */
export async function contactCustomTypes(db: DbOrTx): Promise<Map<string, CustomFieldType>> {
  const definitions = await loadCustomDefinitions(db, "contact");
  return new Map(
    definitions
      .filter((definition) => !definition.isArchived)
      .map((definition) => [definition.key, definition.type]),
  );
}

/** Field errors of a contact mapping (keys `contactMapping` and `contactMapping.<fieldId>`). */
function mappingErrors(
  contactMode: FormContactMode,
  fields: readonly StoredField[],
  mapping: Record<string, string>,
  customTypes: ReadonlyMap<string, CustomFieldType>,
): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of contactMappingIssues(
    { contactMode, fields: activeFields(fields), mapping },
    customTypes,
  )) {
    const key =
      issue.fieldId === null || issue.code === "email_optional"
        ? "contactMapping"
        : `contactMapping.${issue.fieldId}`;
    (errors[key] ??= []).push(MAPPING_ISSUE_MESSAGES[issue.code]);
  }
  return errors;
}

/**
 * Questions newly connected to a contact field the person may not change: the
 * form would fill it for them. Connections in `before` stay allowed.
 */
async function restrictedConnections(
  db: DbOrTx,
  ctx: ServiceContext,
  mapping: Record<string, string>,
  before: Record<string, string> = {},
): Promise<string[]> {
  const added = Object.entries(mapping).filter(([fieldId, target]) => before[fieldId] !== target);
  if (added.length === 0) return [];
  const canWrite = await fieldWriteChecker(db, ctx.principal, "contact");
  return added.filter(([, target]) => !canWrite(target)).map(([fieldId]) => fieldId);
}

function refuseRestricted(fieldIds: string[]) {
  const message = "You can't change this contact field";
  throwIfErrors(Object.fromEntries(fieldIds.map((id) => [`contactMapping.${id}`, [message]])));
}

/** Drops mapping entries that no longer fit (question removed, type changed, custom field archived). */
function keepValidMapping(
  fields: readonly StoredField[],
  mapping: Record<string, string>,
  customTypes: ReadonlyMap<string, CustomFieldType>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [fieldId, target] of Object.entries(mapping)) {
    const single = { ...result, [fieldId]: target };
    const issues = contactMappingIssues(
      { contactMode: "none", fields: activeFields(fields), mapping: single },
      customTypes,
    );
    if (!issues.some((issue) => issue.fieldId === fieldId)) result[fieldId] = target;
  }
  return result;
}

/** Field ids of the form that some submission answered. */
async function answeredFieldIds(db: DbOrTx, formId: string): Promise<Set<string>> {
  const result = await db.execute<{ key: string }>(sql`
    select distinct jsonb_object_keys(${formSubmissions.answers}) as key
    from ${formSubmissions} where ${formSubmissions.formId} = ${formId}`);
  return new Set(result.rows.map((row) => row.key));
}

/** Serializes slug choices, so two forms never pick the same free address. */
async function lockSlugs(db: DbOrTx) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('forms:slug'))`);
}

async function slugTaken(db: DbOrTx, slug: string, exceptId: string | null): Promise<boolean> {
  const [row] = await db
    .select({ id: forms.id })
    .from(forms)
    .where(
      and(
        eq(forms.slug, slug),
        isNull(forms.deletedAt),
        exceptId ? sql`${forms.id} <> ${exceptId}` : undefined,
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function freeSlug(db: DbOrTx, base: string): Promise<string> {
  const rows = await db
    .select({ slug: forms.slug })
    .from(forms)
    .where(and(isNull(forms.deletedAt), sql`(${forms.slug} = ${base} or ${forms.slug} like ${`${base}-%`})`));
  const taken = new Set(rows.map((row) => row.slug));
  return uniqueName(base, (candidate) => taken.has(candidate), 80);
}

async function assertSlugFree(db: DbOrTx, slug: string, exceptId: string | null) {
  if (await slugTaken(db, slug, exceptId)) {
    throw validationError({ slug: ["Another form uses this address"] }, "Another form uses this address");
  }
}

function throwIfErrors(errors: Record<string, string[]>) {
  if (Object.keys(errors).length > 0) throw validationError(errors);
}

/** Audit and change snapshot of the stored columns. */
function snapshot(row: FormRow): Record<string, unknown> {
  return {
    title: row.title,
    slug: row.slug,
    status: row.status,
    locale: row.locale,
    contactMode: row.contactMode,
    captcha: row.captcha,
    ownerId: row.ownerId,
    teamId: row.teamId,
    fields: activeFields(row.fields).length,
  };
}

// ── Create ───────────────────────────────────────────────────────────────

type NewForm = Omit<typeof forms.$inferInsert, "id" | "slug"> & { slug?: string };

async function insertForm(
  ctx: ServiceContext,
  tx: DbOrTx,
  values: NewForm,
  slugBase: string,
): Promise<FormRow> {
  await lockSlugs(tx);
  let slug = values.slug;
  if (slug) await assertSlugFree(tx, slug, null);
  else slug = await freeSlug(tx, slugify(slugBase) || "form");
  const [row] = await tx
    .insert(forms)
    .values({ ...values, slug })
    .returning();
  await grantCreatorAccess(tx, ctx, "form", row!.id);
  await audit(tx, ctx, { action: "create", entityType: "form", entityId: row!.id, changes: snapshot(row!) });
  await notifyOwnerChange(tx, ctx, {
    entityType: "form",
    entityId: row!.id,
    title: row!.title,
    previousOwnerId: null,
    newOwnerId: row!.ownerId,
  });
  return row!;
}

/** `POST /forms`. Members and above; the creator owns the form unless `ownerId` says otherwise. */
export async function createForm(ctx: ServiceContext, input: FormCreate): Promise<Form> {
  requireWriter(ctx);
  requireRole(ctx, "member");
  const data = input as CreateInput;
  const row = await ctx.db.transaction(async (tx) => {
    await assertOwner(tx, data.ownerId);
    await assertTeam(tx, ctx, data.teamId);
    const merged = mergeFields([], data.fields ?? [], new Set());
    throwIfErrors(merged.errors);
    const contactMode = data.contactMode ?? "none";
    const mapping = data.contactMapping ?? {};
    throwIfErrors(mappingErrors(contactMode, merged.fields, mapping, await contactCustomTypes(tx)));
    refuseRestricted(await restrictedConnections(tx, ctx, mapping));
    return insertForm(
      ctx,
      tx,
      {
        title: data.title,
        description: data.description || null,
        slug: data.slug,
        locale: data.locale ?? config().DEFAULT_LOCALE,
        fields: merged.fields,
        contactMode,
        contactMapping: mapping,
        contactTags: cleanTagNames(data.contactTags ?? []),
        captcha: data.captcha ?? true,
        successMessage: data.successMessage || null,
        ownerId:
          data.ownerId !== undefined ? data.ownerId : ctx.principal.kind === "user" ? ctx.principal.id : null,
        teamId: data.teamId ?? null,
      },
      data.title,
    );
  });
  return present(ctx, row);
}

// ── Change ───────────────────────────────────────────────────────────────

/** `PATCH /forms/{id}`. Owner and team changes need manage access. */
export async function updateForm(ctx: ServiceContext, id: string, input: FormPatch): Promise<Form> {
  requireWriter(ctx);
  const data = input as Partial<CreateInput>;
  const row = await ctx.db.transaction(async (tx) => {
    const level = await requireAccess(ctx, "form", id, "write", tx);
    const before = await loadFormRow(tx, id, true);
    const ownerChanges = data.ownerId !== undefined && data.ownerId !== before.ownerId;
    const teamChanges = data.teamId !== undefined && data.teamId !== before.teamId;
    if ((ownerChanges || teamChanges) && level !== "manage") {
      throw forbidden("Only people who manage this form can change its owner or team");
    }
    if (ownerChanges) await assertOwner(tx, data.ownerId);
    if (teamChanges) await assertTeam(tx, ctx, data.teamId);

    let fields = before.fields;
    if (data.fields !== undefined) {
      const merged = mergeFields(before.fields, data.fields, await answeredFieldIds(tx, id));
      throwIfErrors(merged.errors);
      fields = merged.fields;
    }
    const customTypes = await contactCustomTypes(tx);
    const contactMode = data.contactMode ?? before.contactMode;
    const mapping =
      data.contactMapping !== undefined
        ? data.contactMapping
        : keepValidMapping(fields, before.contactMapping, customTypes);
    throwIfErrors(mappingErrors(contactMode, fields, mapping, customTypes));
    refuseRestricted(await restrictedConnections(tx, ctx, mapping, before.contactMapping));

    const changes: Partial<typeof forms.$inferInsert> = {
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.description !== undefined ? { description: data.description || null } : {}),
      ...(data.locale !== undefined ? { locale: data.locale } : {}),
      ...(data.fields !== undefined ? { fields } : {}),
      ...(data.contactMode !== undefined ? { contactMode } : {}),
      ...(JSON.stringify(mapping) !== JSON.stringify(before.contactMapping)
        ? { contactMapping: mapping }
        : {}),
      ...(data.contactTags !== undefined ? { contactTags: cleanTagNames(data.contactTags) } : {}),
      ...(data.captcha !== undefined ? { captcha: data.captcha } : {}),
      ...(data.successMessage !== undefined ? { successMessage: data.successMessage || null } : {}),
      ...(ownerChanges ? { ownerId: data.ownerId } : {}),
      ...(teamChanges ? { teamId: data.teamId } : {}),
    };
    if (data.slug !== undefined && data.slug !== before.slug) {
      await lockSlugs(tx);
      await assertSlugFree(tx, data.slug, id);
      changes.slug = data.slug;
    }
    const [after] = await tx
      .update(forms)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(forms.id, id))
      .returning();
    const { fields: _fields, ...comparable } = changes;
    const changed: Record<string, unknown> = diff(before, comparable);
    if (data.fields !== undefined && JSON.stringify(before.fields) !== JSON.stringify(fields)) {
      changed.fields = [activeFields(before.fields).length, activeFields(fields).length];
    }
    if (Object.keys(changed).length > 0) {
      await audit(tx, ctx, { action: "update", entityType: "form", entityId: id, changes: changed });
    }
    if (ownerChanges) {
      await notifyOwnerChange(tx, ctx, {
        entityType: "form",
        entityId: id,
        title: after!.title,
        previousOwnerId: before.ownerId,
        newOwnerId: after!.ownerId,
      });
    }
    return after!;
  });
  return present(ctx, row);
}

const TRANSITIONS = {
  publish: { from: "draft", to: "published", message: "Only drafts can be published" },
  close: { from: "published", to: "closed", message: "Only published forms can be closed" },
  reopen: { from: "closed", to: "published", message: "Only closed forms can be reopened" },
} as const;

/** `POST /forms/{id}/publish|close|reopen`. Publishing needs questions and a valid contact mapping. */
export async function changeStatus(
  ctx: ServiceContext,
  id: string,
  action: keyof typeof TRANSITIONS,
): Promise<Form> {
  requireWriter(ctx);
  const transition = TRANSITIONS[action];
  const row = await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "form", id, "write", tx);
    const before = await loadFormRow(tx, id, true);
    if (before.status !== transition.from) throw conflict(transition.message);
    if (transition.to === "published") {
      if (activeFields(before.fields).length === 0) {
        throw validationError({ fields: ["Add at least one question"] }, "Add at least one question first");
      }
      throwIfErrors(
        mappingErrors(before.contactMode, before.fields, before.contactMapping, await contactCustomTypes(tx)),
      );
    }
    const [after] = await tx
      .update(forms)
      .set({ status: transition.to, updatedAt: new Date() })
      .where(eq(forms.id, id))
      .returning();
    await audit(tx, ctx, {
      action: "update",
      entityType: "form",
      entityId: id,
      changes: { status: [before.status, after!.status] },
    });
    return after!;
  });
  return present(ctx, row);
}

/** `DELETE /forms/{id}`: soft delete; the public page disappears, submissions stay. */
export async function deleteForm(ctx: ServiceContext, id: string): Promise<void> {
  requireWriter(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "form", id, "manage", tx);
    await tx.update(forms).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(forms.id, id));
    await audit(tx, ctx, { action: "delete", entityType: "form", entityId: id });
  });
}

/** `POST /forms/{id}/duplicate`: a draft copy with the same questions and settings. */
export async function duplicateForm(ctx: ServiceContext, id: string): Promise<Form> {
  requireWriter(ctx);
  requireRole(ctx, "member");
  await requireAccess(ctx, "form", id, "read");
  const row = await ctx.db.transaction(async (tx) => {
    const source = await loadFormRow(tx, id);
    const merged = mergeFields([], activeFields(source.fields).map(toInput), new Set());
    const customTypes = await contactCustomTypes(tx);
    const mapping = keepValidMapping(merged.fields, source.contactMapping, customTypes);
    for (const fieldId of await restrictedConnections(tx, ctx, mapping)) delete mapping[fieldId];
    const contactValid =
      Object.keys(mappingErrors(source.contactMode, merged.fields, mapping, customTypes)).length === 0;
    const principal = ctx.principal;
    const keepTeam =
      source.teamId !== null &&
      (roleAtLeast(principal.role, "admin") ||
        principal.role === "manager" ||
        (principal.kind === "user" && principal.teamIds.includes(source.teamId)));
    const title = `${source.title} (copy)`.slice(0, 200);
    return insertForm(
      ctx,
      tx,
      {
        title,
        description: source.description,
        locale: source.locale,
        fields: merged.fields,
        contactMode: contactValid ? source.contactMode : "none",
        contactMapping: mapping,
        contactTags: source.contactTags,
        captcha: source.captcha,
        successMessage: source.successMessage,
        ownerId: principal.kind === "user" ? principal.id : null,
        teamId: keepTeam ? source.teamId : null,
      },
      `${source.slug}-copy`,
    );
  });
  return present(ctx, row);
}
