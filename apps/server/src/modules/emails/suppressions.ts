import { and, count, desc, eq, ilike, type SQL } from "drizzle-orm";
import type { Suppression, SuppressionInput, SuppressionListQuery } from "@crm/shared/api/email";
import type { ListResponse } from "@crm/shared/api/common";
import { emailSuppressions } from "../../db/schema";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { addressHash } from "../../core/crypto";
import { notFound } from "../../http/errors";
import { suppress, unsuppress } from "../../email/suppression";

/** Administration of the suppression list (Admin → Email accounts → Suppressions). */
function toDto(row: typeof emailSuppressions.$inferSelect): Suppression {
  return {
    addressHash: row.addressHash,
    email: row.email,
    reason: row.reason,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listSuppressions(
  ctx: ServiceContext,
  query: SuppressionListQuery,
): Promise<ListResponse<Suppression>> {
  requireAdmin(ctx);
  const conditions: SQL[] = [];
  if (query.reason) conditions.push(eq(emailSuppressions.reason, query.reason));
  if (query.q) {
    conditions.push(ilike(emailSuppressions.email, `%${query.q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [total] = await ctx.db.select({ count: count() }).from(emailSuppressions).where(where);
  const rows = await ctx.db
    .select()
    .from(emailSuppressions)
    .where(where)
    .orderBy(desc(emailSuppressions.createdAt), emailSuppressions.addressHash)
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return { items: rows.map(toDto), total: total?.count ?? 0, page: query.page, pageSize: query.pageSize };
}

export async function addSuppression(ctx: ServiceContext, input: SuppressionInput): Promise<Suppression> {
  requireAdmin(ctx);
  const result = await ctx.db.transaction(async (tx) => {
    const outcome = await suppress(
      tx,
      { email: input.email, reason: input.reason ?? "manual", source: "admin" },
      ctx,
    );
    await audit(tx, ctx, {
      action: "email_suppression.added",
      category: "security",
      entityType: "email_suppression",
      changes: { reason: outcome.reason, contacts: outcome.contactIds.length },
    });
    const [row] = await tx
      .select()
      .from(emailSuppressions)
      .where(eq(emailSuppressions.addressHash, addressHash(input.email)));
    return row!;
  });
  return toDto(result);
}

export async function removeSuppression(ctx: ServiceContext, hash: string): Promise<void> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const removed = await unsuppress(tx, { addressHash: hash }, ctx);
    if (!removed) throw notFound();
    await audit(tx, ctx, {
      action: "email_suppression.removed",
      category: "security",
      entityType: "email_suppression",
    });
  });
}
