import { and, count, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuditList, AuditQuery } from "@crm/shared/api/audit";
import { apiKeys, auditLog, users } from "../../db/schema";
import { requireSuperadmin, type ServiceContext } from "../../core/context";
import { iso } from "../users/service";
import { urlServer } from "../webhooks/url";

const subjects = alias(users, "subject_users");
const actors = alias(users, "actor_users");

/** Entries of 0.2.3 and earlier hold the whole URL of a webhook, a secret: only its server is shown. */
function shownChanges({ entityType, changes }: typeof auditLog.$inferSelect): Record<string, unknown> {
  if (entityType !== "webhook" || changes.url === undefined) return changes;
  const shown = (url: unknown) => (typeof url === "string" ? urlServer(url) : null);
  return { ...changes, url: Array.isArray(changes.url) ? changes.url.map(shown) : shown(changes.url) };
}

/** Audit entries, newest first, with current names of actors and subjects. */
export async function listAudit(ctx: ServiceContext, query: AuditQuery): Promise<AuditList> {
  requireSuperadmin(ctx);
  const { page, pageSize } = query;
  const conditions: SQL[] = [];
  if (query.category) conditions.push(eq(auditLog.category, query.category));
  if (query.action) {
    // `user.` finds every action of that family; otherwise the exact action.
    conditions.push(
      query.action.endsWith(".")
        ? sql`${auditLog.action} like ${`${query.action.replace(/[\\%_]/g, "\\$&")}%`}`
        : eq(auditLog.action, query.action),
    );
  }
  if (query.entityType) conditions.push(eq(auditLog.entityType, query.entityType));
  if (query.entityId) conditions.push(eq(auditLog.entityId, query.entityId));
  if (query.actorId) conditions.push(eq(auditLog.actorId, query.actorId));
  if (query.subjectUserId) conditions.push(eq(auditLog.subjectUserId, query.subjectUserId));
  if (query.from) conditions.push(gte(auditLog.createdAt, new Date(query.from)));
  if (query.to) conditions.push(lt(auditLog.createdAt, new Date(query.to)));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [total] = await ctx.db.select({ count: count() }).from(auditLog).where(where);
  const rows = await ctx.db
    .select({
      entry: auditLog,
      actorName: actors.name,
      apiKeyName: apiKeys.name,
      subjectName: subjects.name,
    })
    .from(auditLog)
    .leftJoin(actors, sql`${auditLog.actorKind} = 'user' and ${actors.id}::text = ${auditLog.actorId}`)
    .leftJoin(apiKeys, sql`${auditLog.actorKind} = 'api_key' and ${apiKeys.id}::text = ${auditLog.actorId}`)
    .leftJoin(subjects, eq(subjects.id, auditLog.subjectUserId))
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    items: rows.map(({ entry, actorName, apiKeyName, subjectName }) => ({
      id: entry.id,
      category: entry.category,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      changes: shownChanges(entry),
      actor: { kind: entry.actorKind, id: entry.actorId, label: actorName ?? apiKeyName ?? entry.actorLabel },
      subjectUser: entry.subjectUserId ? { id: entry.subjectUserId, name: subjectName ?? null } : null,
      ipAddress: entry.ipAddress,
      userAgent: entry.userAgent,
      createdAt: iso(entry.createdAt)!,
    })),
    total: total?.count ?? 0,
    page,
    pageSize,
  };
}
