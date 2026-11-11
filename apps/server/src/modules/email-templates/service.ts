import { and, asc, count, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type {
  EmailPreview,
  EmailPreviewInput,
  EmailTemplate,
  EmailTemplateCreate,
  EmailTemplateListQuery,
  EmailTemplatePatch,
} from "@crm/shared/api/email-templates";
import type { ListResponse } from "@crm/shared/api/common";
import type { DbOrTx } from "../../db/client";
import { emailTemplates, objectGrants, teams, users } from "../../db/schema";
import { requireRole, requireScope, type ServiceContext } from "../../core/context";
import { requireAccess, visibleWhere } from "../../access/records";
import { levelFor, type Grant } from "../../access/rule";
import { audit, diff } from "../../core/audit";
import { sanitizeRichText } from "../../core/sanitize";
import { getSetting } from "../../core/settings";
import { searchCondition } from "../../core/search-text";
import { fieldError, notFound } from "../../http/errors";
import {
  exampleMergeData,
  mergeDataForContact,
  renderEmail,
  senderMergeData,
  validateMergeFields,
} from "../../email/merge";

/**
 * Email templates: a name, a subject and a rich-text body with merge fields,
 * filed under a category. Access follows the sharing rule for
 * `email_template`: everyone with read access can use a template; members
 * create them; the owner and people with manage access edit and delete.
 */
type Row = typeof emailTemplates.$inferSelect;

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
    .where(and(eq(objectGrants.entityType, "email_template"), inArray(objectGrants.entityId, ids)));
  for (const row of rows) result.set(row.entityId, [...(result.get(row.entityId) ?? []), row]);
  return result;
}

async function toDtos(ctx: ServiceContext, rows: Row[]): Promise<EmailTemplate[]> {
  const ownerIds = [...new Set(rows.map((row) => row.ownerId).filter((id): id is string => id !== null))];
  const teamIds = [...new Set(rows.map((row) => row.teamId).filter((id): id is string => id !== null))];
  const [owners, teamRows, grants] = await Promise.all([
    ownerIds.length
      ? ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds))
      : [],
    teamIds.length
      ? ctx.db.select({ id: teams.id, name: teams.name }).from(teams).where(inArray(teams.id, teamIds))
      : [],
    grantsFor(
      ctx.db,
      rows.map((row) => row.id),
    ),
  ]);
  const ownerNames = new Map(owners.map((row) => [row.id, row.name]));
  const teamNames = new Map(teamRows.map((row) => [row.id, row.name]));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    subject: row.subject,
    bodyHtml: row.bodyHtml,
    category: row.category,
    owner: row.ownerId ? { id: row.ownerId, label: ownerNames.get(row.ownerId) ?? "" } : null,
    team: row.teamId ? { id: row.teamId, label: teamNames.get(row.teamId) ?? "" } : null,
    access:
      levelFor(ctx.principal, {
        ownerId: row.ownerId,
        teamId: row.teamId,
        grants: grants.get(row.id) ?? [],
      }) ?? "read",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function listTemplates(
  ctx: ServiceContext,
  query: EmailTemplateListQuery,
): Promise<ListResponse<EmailTemplate>> {
  requireScope(ctx, "mailings:read");
  const conditions = [visibleWhere(ctx, "email_template", "read")];
  if (query.category) conditions.push(eq(emailTemplates.category, query.category));
  const search = query.q
    ? searchCondition(sql`crm_fold(${emailTemplates.name} || ' ' || ${emailTemplates.subject})`, query.q)
    : undefined;
  if (search) conditions.push(search);
  const where = and(...conditions);
  const [total] = await ctx.db.select({ count: count() }).from(emailTemplates).where(where);
  const rows = await ctx.db
    .select()
    .from(emailTemplates)
    .where(where)
    .orderBy(asc(emailTemplates.name), asc(emailTemplates.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: await toDtos(ctx, rows),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function templateCategories(ctx: ServiceContext): Promise<{ categories: string[] }> {
  requireScope(ctx, "mailings:read");
  const rows = await ctx.db
    .selectDistinct({ category: emailTemplates.category })
    .from(emailTemplates)
    .where(and(visibleWhere(ctx, "email_template", "read"), isNotNull(emailTemplates.category)))
    .orderBy(asc(emailTemplates.category));
  return { categories: rows.map((row) => row.category!).filter(Boolean) };
}

async function loadRow(db: DbOrTx, id: string): Promise<Row> {
  const [row] = await db.select().from(emailTemplates).where(eq(emailTemplates.id, id));
  if (!row || row.deletedAt) throw notFound();
  return row;
}

export async function getTemplate(ctx: ServiceContext, id: string): Promise<EmailTemplate> {
  requireScope(ctx, "mailings:read");
  await requireAccess(ctx, "email_template", id, "read");
  return (await toDtos(ctx, [await loadRow(ctx.db, id)]))[0]!;
}

function checkContent(input: { subject?: string; bodyHtml?: string }) {
  const unknown = validateMergeFields([input.subject, input.bodyHtml]);
  if (unknown.length > 0) {
    throw fieldError(
      input.bodyHtml && validateMergeFields([input.bodyHtml]).length > 0 ? "bodyHtml" : "subject",
      `Unknown merge fields: ${unknown.map((key) => `{{${key}}}`).join(", ")}`,
    );
  }
}

async function checkTeam(ctx: ServiceContext, teamId: string | null | undefined) {
  if (!teamId) return;
  const [team] = await ctx.db.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId));
  const principal = ctx.principal;
  const allowed =
    team &&
    (principal.kind === "system" ||
      principal.role === "admin" ||
      principal.role === "manager" ||
      (principal.kind === "user" && principal.teamIds.includes(teamId)));
  if (!allowed) throw fieldError("teamId", "Choose one of your teams");
}

export async function createTemplate(
  ctx: ServiceContext,
  input: EmailTemplateCreate,
): Promise<EmailTemplate> {
  requireRole(ctx, "member");
  requireScope(ctx, "mailings:write");
  checkContent(input);
  await checkTeam(ctx, input.teamId);
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(emailTemplates)
      .values({
        name: input.name,
        subject: input.subject,
        bodyHtml: sanitizeRichText(input.bodyHtml),
        category: input.category || null,
        ownerId: ctx.principal.kind === "user" ? ctx.principal.id : null,
        teamId: input.teamId ?? null,
      })
      .returning();
    if (ctx.principal.kind === "api_key") {
      // An API key owns nothing; it keeps manage access to what it created.
      await tx.insert(objectGrants).values({
        entityType: "email_template",
        entityId: row!.id,
        principalType: "api_key",
        principalId: ctx.principal.id,
        level: "manage",
      });
    }
    await audit(tx, ctx, {
      action: "create",
      entityType: "email_template",
      entityId: row!.id,
      changes: { name: row!.name, subject: row!.subject, category: row!.category, teamId: row!.teamId },
    });
    return row!.id;
  });
  return getTemplate(ctx, id);
}

export async function updateTemplate(
  ctx: ServiceContext,
  id: string,
  input: EmailTemplatePatch,
): Promise<EmailTemplate> {
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "email_template", id, "manage");
  checkContent(input);
  if (input.teamId !== undefined) await checkTeam(ctx, input.teamId);
  await ctx.db.transaction(async (tx) => {
    const before = await loadRow(tx, id);
    const changes = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.bodyHtml !== undefined ? { bodyHtml: sanitizeRichText(input.bodyHtml) } : {}),
      ...(input.category !== undefined ? { category: input.category || null } : {}),
      ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    };
    await tx
      .update(emailTemplates)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(emailTemplates.id, id));
    const { bodyHtml: _body, ...comparable } = changes;
    const changed = diff(before, comparable);
    if (changes.bodyHtml !== undefined && changes.bodyHtml !== before.bodyHtml) changed.bodyHtml = ["…", "…"];
    await audit(tx, ctx, { action: "update", entityType: "email_template", entityId: id, changes: changed });
  });
  return getTemplate(ctx, id);
}

export async function deleteTemplate(ctx: ServiceContext, id: string): Promise<void> {
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "email_template", id, "manage");
  await ctx.db.transaction(async (tx) => {
    await tx.update(emailTemplates).set({ deletedAt: new Date() }).where(eq(emailTemplates.id, id));
    await audit(tx, ctx, { action: "delete", entityType: "email_template", entityId: id });
  });
}

/**
 * Renders a subject and body for a contact the principal can read, or with
 * example values. Unknown placeholders are listed, not rejected.
 */
export async function previewEmail(ctx: ServiceContext, input: EmailPreviewInput): Promise<EmailPreview> {
  let data = exampleMergeData();
  let sample = true;
  if (input.contactId) {
    requireScope(ctx, "contacts:read");
    await requireAccess(ctx, "contact", input.contactId, "read");
    const contactData = await mergeDataForContact(ctx.db, input.contactId);
    if (!contactData) throw notFound();
    data = { ...data, ...contactData };
    sample = false;
  }
  const principal = ctx.principal;
  data = {
    ...data,
    ...(await senderMergeData(ctx.db, {
      name: principal.kind === "user" ? principal.name : null,
      email: principal.kind === "user" ? principal.email : null,
    })),
  };
  const signature = input.includeSignature ? await getSetting(ctx.db, "emailSignatureHtml") : "";
  const bodyHtml = signature ? `${input.bodyHtml}${signature}` : input.bodyHtml;
  const rendered = renderEmail({ subject: input.subject, bodyHtml }, data);
  return { ...rendered, unknownFields: validateMergeFields([input.subject, bodyHtml]), sample };
}
