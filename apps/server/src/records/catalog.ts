import { asc, eq } from "drizzle-orm";
import type { FieldCatalog, FieldDescriptor } from "@crm/shared/api/records";
import { roleAllows } from "../access/rule";
import { fieldWriteChecker } from "../access/fields";
import type { ServiceContext } from "../core/context";
import { propertyGroups } from "../db/schema";
import type { Principal } from "../auth/principal";
import type { RecordTypeDefinition } from "./definition";
import { loadFieldSet, type FieldSet, type ResolvedField } from "./fields";
import { getSetting } from "../core/settings";
import { recordType } from "./registry";
import { requireAnyScope } from "./scopes";

/** Whether the principal may write records of the type at all (role and API key scope). */
export function canWriteType(principal: Principal, definition: RecordTypeDefinition): boolean {
  if (!roleAllows(principal.role, "write")) return false;
  return principal.kind !== "api_key" || principal.scopes.includes(definition.scopes.write);
}

export function describeField(field: ResolvedField, writable: boolean): FieldDescriptor {
  return {
    key: field.key,
    label: field.label,
    kind: field.kind,
    source: field.source,
    description: field.description,
    ...(field.options ? { options: field.options } : {}),
    ...(field.relation ? { relation: field.relation } : {}),
    ...(field.currency ? { currency: field.currency } : {}),
    filterable: field.filterable,
    sortable: field.sortable,
    editable: field.editable,
    writable,
    required: field.required,
    defaultVisible: field.defaultVisible,
    primary: field.primary,
    groupId: field.groupId,
    archived: field.archived,
  };
}

/** The catalog of a field set (pure): core fields and active custom fields. */
export function buildCatalog(
  set: FieldSet,
  groups: FieldCatalog["groups"],
  canWrite: (fieldKey: string) => boolean,
): FieldCatalog {
  return {
    entityType: set.definition.type,
    fields: set.fields
      .filter((field) => !field.archived)
      .map((field) => describeField(field, field.input && canWrite(field.key))),
    groups,
  };
}

/** `GET /metadata/{entityType}/fields`: the fields the principal sees, with `writable` per field. */
export async function fieldCatalog(ctx: ServiceContext, entityType: string): Promise<FieldCatalog> {
  const definition = recordType(entityType);
  requireAnyScope(ctx, ["metadata:read", definition.scopes.read]);
  const currency = await getSetting(ctx.db, "defaultCurrency");
  const set = await loadFieldSet(ctx.db, definition, currency);
  const groups = await ctx.db
    .select({ id: propertyGroups.id, name: propertyGroups.name, displayOrder: propertyGroups.displayOrder })
    .from(propertyGroups)
    .where(eq(propertyGroups.entityType, definition.type))
    .orderBy(asc(propertyGroups.displayOrder), asc(propertyGroups.name));
  const writesType = canWriteType(ctx.principal, definition);
  const permitted = writesType
    ? await fieldWriteChecker(ctx.db, ctx.principal, definition.type)
    : () => false;
  return buildCatalog(set, groups, (key) => writesType && permitted(key));
}
