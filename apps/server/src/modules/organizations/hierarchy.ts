import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type { OrganizationChildren } from "@crm/shared/api/organizations";
import { organizations } from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { requireAccess, visibleWhere } from "../../access/records";
import { loadOrganizationRow, READ_SCOPE } from "./service";

/** At most this many children are listed; `total` tells how many there are. */
export const CHILDREN_LIMIT = 500;

/**
 * `GET /organizations/{id}/children`: active child organizations the
 * principal can read, by name. Administrators can list the children of a
 * deleted organization too (they keep it as their parent).
 */
export async function listChildren(ctx: ServiceContext, id: string): Promise<OrganizationChildren> {
  requireScope(ctx, READ_SCOPE);
  const row = await loadOrganizationRow(ctx.db, id, {
    includeDeleted: roleAtLeast(ctx.principal.role, "admin"),
  });
  if (!row.deletedAt) await requireAccess(ctx, "organization", id, "read");
  const where = and(eq(organizations.parentId, id), visibleWhere(ctx, "organization", "read"));
  const [rows, [total]] = await Promise.all([
    ctx.db
      .select({
        id: organizations.id,
        name: organizations.name,
        type: organizations.type,
        website: organizations.website,
        addressCity: organizations.addressCity,
      })
      .from(organizations)
      .where(where)
      .orderBy(sql`lower(${organizations.name})`, asc(organizations.id))
      .limit(CHILDREN_LIMIT),
    ctx.db.select({ total: count() }).from(organizations).where(where),
  ]);
  return { items: rows, total: Number(total?.total ?? 0) };
}
