import { roleAtLeast } from "@crm/shared/roles";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { fieldPermissions } from "../db/schema";
import type { Principal } from "../auth/principal";
import { forbidden } from "../http/errors";

/**
 * Field-level write restrictions. A field without rows in field_permissions is
 * writable by everyone who may write the record; a field with rows only by the
 * listed roles and teams, and administrators.
 */
export async function fieldWriteChecker(
  db: DbOrTx,
  principal: Principal,
  entityType: string,
): Promise<(fieldKey: string) => boolean> {
  if (principal.kind === "system" || roleAtLeast(principal.role, "admin")) return () => true;
  const rows = await db.select().from(fieldPermissions).where(eq(fieldPermissions.entityType, entityType));
  const byField = new Map<string, typeof rows>();
  for (const row of rows) byField.set(row.fieldKey, [...(byField.get(row.fieldKey) ?? []), row]);
  const teams = principal.kind === "user" ? principal.teamIds : [];
  return (fieldKey) => {
    const allowed = byField.get(fieldKey);
    if (!allowed) return true;
    return allowed.some(
      (row) =>
        (row.principalType === "role" && row.principalId === principal.role) ||
        (row.principalType === "team" && teams.includes(row.principalId)),
    );
  };
}

/** Throws 403 naming the first field the principal may not change. */
export async function assertFieldsWritable(
  db: DbOrTx,
  principal: Principal,
  entityType: string,
  fieldKeys: string[],
) {
  if (fieldKeys.length === 0) return;
  const canWrite = await fieldWriteChecker(db, principal, entityType);
  const denied = fieldKeys.find((key) => !canWrite(key));
  if (denied) throw forbidden(`You can't change the field ${denied}`);
}
