import { and, eq, inArray, isNull } from "drizzle-orm";
import { ROLES } from "@crm/shared/roles";
import { isRecordType } from "@crm/shared/entities";
import type { FieldPermission, FieldPermissionInput } from "@crm/shared/api/metadata";
import { customFieldDefinitions, fieldPermissions, teams } from "../../db/schema";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { notFound, validationError } from "../../http/errors";
import { customKeyOf } from "../../records/fields";
import { isRegisteredType, recordType } from "../../records/registry";
import type { DbOrTx } from "../../db/client";

/**
 * Field-level write restrictions (Admin → Properties → Permissions). The
 * access check itself is `assertFieldsWritable` (access/fields.ts).
 */

const ROLE_LABELS: Record<string, string> = {
  viewer: "Viewer",
  member: "Member",
  manager: "Manager",
  admin: "Administrator",
  superadmin: "Superadmin",
};

function entityOf(entityType: string) {
  if (!isRecordType(entityType)) throw notFound("Unknown record type");
  return entityType;
}

async function teamNames(db: DbOrTx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: teams.id, name: teams.name }).from(teams).where(inArray(teams.id, ids));
  return new Map(rows.map((row) => [row.id, row.name]));
}

async function load(db: DbOrTx, entityType: string, fieldKey?: string): Promise<FieldPermission[]> {
  const rows = await db
    .select()
    .from(fieldPermissions)
    .where(
      and(
        eq(fieldPermissions.entityType, entityType),
        fieldKey === undefined ? undefined : eq(fieldPermissions.fieldKey, fieldKey),
      ),
    )
    .orderBy(fieldPermissions.fieldKey, fieldPermissions.principalType, fieldPermissions.principalId);
  const names = await teamNames(
    db,
    rows.filter((row) => row.principalType === "team").map((row) => row.principalId),
  );
  const byField = new Map<string, FieldPermission>();
  for (const row of rows) {
    const entry = byField.get(row.fieldKey) ?? { fieldKey: row.fieldKey, principals: [] };
    entry.principals.push({
      type: row.principalType,
      id: row.principalId,
      label:
        row.principalType === "role"
          ? (ROLE_LABELS[row.principalId] ?? row.principalId)
          : (names.get(row.principalId) ?? "Deleted team"),
    });
    byField.set(row.fieldKey, entry);
  }
  return [...byField.values()];
}

/** `GET /metadata/{entityType}/field-permissions`: restricted fields only. */
export async function listFieldPermissions(
  ctx: ServiceContext,
  entityType: string,
): Promise<FieldPermission[]> {
  requireAdmin(ctx);
  return load(ctx.db, entityOf(entityType));
}

/** A core field of the write API, or an existing custom field. */
async function checkFieldKey(db: DbOrTx, entityType: string, fieldKey: string) {
  const custom = customKeyOf(fieldKey);
  if (custom !== null) {
    const [row] = await db
      .select({ id: customFieldDefinitions.id })
      .from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.entityType, entityType), eq(customFieldDefinitions.key, custom)));
    if (!row) throw notFound("Unknown field");
    return;
  }
  if (isRegisteredType(entityType)) {
    const field = recordType(entityType).fields.find((candidate) => candidate.key === fieldKey);
    if (!field || !(field.input ?? field.editable)) throw notFound("Unknown field, or one nobody can change");
    return;
  }
  if (!/^[a-z][a-zA-Z0-9]{0,63}$/.test(fieldKey)) throw notFound("Unknown field");
}

/**
 * `PUT /metadata/{entityType}/field-permissions/{fieldKey}`: replaces who may
 * change the field; an empty list lifts the restriction. Security audit.
 */
export async function setFieldPermissions(
  ctx: ServiceContext,
  entityType: string,
  fieldKey: string,
  input: FieldPermissionInput,
): Promise<FieldPermission> {
  requireAdmin(ctx);
  const entity = entityOf(entityType);
  const principals = input.principals.filter(
    (principal, index) =>
      input.principals.findIndex((other) => other.type === principal.type && other.id === principal.id) ===
      index,
  );
  const issues: string[] = [];
  for (const principal of principals) {
    if (principal.type === "role" && !(ROLES as readonly string[]).includes(principal.id)) {
      issues.push(`Unknown role: ${principal.id}`);
    }
  }
  return ctx.db.transaction(async (tx) => {
    await checkFieldKey(tx, entity, fieldKey);
    const teamIds = principals
      .filter((principal) => principal.type === "team")
      .map((principal) => principal.id);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const valid = teamIds.filter((id) => uuid.test(id));
    const found = valid.length
      ? await tx
          .select({ id: teams.id })
          .from(teams)
          .where(and(inArray(teams.id, valid), isNull(teams.archivedAt)))
      : [];
    for (const id of teamIds) {
      if (!found.some((row) => row.id === id)) issues.push(`Unknown or archived team: ${id}`);
    }
    if (issues.length > 0) throw validationError({ principals: issues });
    const [before] = await load(tx, entity, fieldKey);
    await tx
      .delete(fieldPermissions)
      .where(and(eq(fieldPermissions.entityType, entity), eq(fieldPermissions.fieldKey, fieldKey)));
    if (principals.length > 0) {
      await tx.insert(fieldPermissions).values(
        principals.map((principal) => ({
          entityType: entity,
          fieldKey,
          principalType: principal.type,
          principalId: principal.id,
        })),
      );
    }
    const [after] = await load(tx, entity, fieldKey);
    await audit(tx, ctx, {
      action: "field_permissions.updated",
      category: "security",
      entityType: entity,
      changes: {
        fieldKey,
        before: (before?.principals ?? []).map(({ type, id }) => ({ type, id })),
        after: (after?.principals ?? []).map(({ type, id }) => ({ type, id })),
      },
    });
    return after ?? { fieldKey, principals: [] };
  });
}
