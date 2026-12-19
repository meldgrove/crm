import { moduleEnabled } from "../../core/modules";
import { and, asc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import {
  hasOptions,
  isSearchableType,
  maxTextLength,
  typeChangeKeepsValues,
  type CustomFieldDefinition,
  type CustomFieldType,
  type FieldOption,
  type FieldValidation,
} from "@crm/shared/custom-fields";
import { hasCustomFields, type CustomFieldEntity } from "@crm/shared/entities";
import type { CustomFieldInput } from "@crm/shared/api/records";
import type {
  CustomFieldPatch,
  CustomFieldUsage,
  PropertyGroup,
  PropertyGroupInput,
} from "@crm/shared/api/metadata";
import { filterStateSchema, type FilterRule } from "@crm/shared/filters";
import { RECORD_TYPES, type RecordType } from "@crm/shared/entities";
import type { DbOrTx } from "../../db/client";
import { customFieldDefinitions, forms, propertyGroups, savedViews, segments } from "../../db/schema";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit, diff } from "../../core/audit";
import { refreshSearchText } from "../../core/search-text";
import { AppError, notFound, validationError } from "../../http/errors";
import { SHAREABLE_TABLES } from "../../access/records";
import { customKey, type CustomFieldRow } from "../../records/fields";
import { ruleProblem } from "../../records/filters";
import { lockDefinitionsExclusive } from "../../records/locks";
import { requireAnyScope } from "../../records/scopes";

/**
 * Admin → Properties: custom field definitions and property groups.
 * Keys and option values are permanent (records, saved views, segments and
 * integrations store them); see docs/records.md for every rule.
 */

function customFieldEntity(entityType: string): CustomFieldEntity {
  if (!hasCustomFields(entityType)) throw notFound("This record type has no custom fields");
  return entityType;
}

function recordTypeOf(entityType: string): RecordType {
  if (!(RECORD_TYPES as readonly string[]).includes(entityType)) throw notFound("Unknown record type");
  return entityType as RecordType;
}

export function toDefinition(row: CustomFieldRow): CustomFieldDefinition {
  return {
    id: row.id,
    entityType: row.entityType as CustomFieldEntity,
    key: row.key,
    label: row.label,
    description: row.description,
    type: row.type,
    options: row.options,
    validation: row.validation,
    isRequired: row.isRequired,
    isFilterable: row.isFilterable,
    isSearchable: row.isSearchable,
    isVisibleInTable: row.isVisibleInTable,
    isArchived: row.isArchived,
    groupId: row.groupId,
    displayOrder: row.displayOrder,
    // Only administrators manage definitions, and they may change every field.
    writable: true,
  };
}

async function loadDefinition(db: DbOrTx, id: string, forUpdate = false): Promise<CustomFieldRow> {
  const query = db.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, id));
  const [row] = forUpdate ? await query.for("update") : await query;
  if (!row || (row.entityType === "deal" && !(await moduleEnabled("deals", db))))
    throw notFound("This field no longer exists");
  return row;
}

export async function listCustomFields(ctx: ServiceContext, entityType: string) {
  requireAdmin(ctx);
  const entity = customFieldEntity(entityType);
  const rows = await ctx.db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.entityType, entity))
    .orderBy(asc(customFieldDefinitions.displayOrder), asc(customFieldDefinitions.label));
  return rows.map(toDefinition);
}

// ── Validation ───────────────────────────────────────────────────────────

/** A group inside a quantified group, e.g. `(a+)+`, can take exponential time to match. */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/;

function validationIssues(type: CustomFieldType, validation: FieldValidation): Record<string, string[]> {
  const issues: Record<string, string[]> = {};
  if (validation.min !== undefined && validation.max !== undefined && validation.min > validation.max) {
    issues["validation.min"] = ["The minimum is larger than the maximum"];
  }
  if (validation.pattern) {
    try {
      new RegExp(validation.pattern, "u");
      if (NESTED_QUANTIFIER.test(validation.pattern)) {
        issues["validation.pattern"] = ["Avoid repeating a group that itself repeats, e.g. (a+)+"];
      }
    } catch {
      issues["validation.pattern"] = ["Enter a valid regular expression"];
    }
    if (!["text", "textarea", "phone"].includes(type)) {
      issues["validation.pattern"] = ["Only text and phone fields can have a pattern"];
    }
  }
  return issues;
}

function optionIssues(
  type: CustomFieldType,
  options: FieldOption[],
  isRequired: boolean,
): Record<string, string[]> {
  if (!hasOptions(type)) return {};
  if (options.length === 0) return { options: ["Add at least one option"] };
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.value)) return { options: [`The option value "${option.value}" is used twice`] };
    seen.add(option.value);
  }
  if (isRequired && options.every((option) => option.archived)) {
    return { options: ["A required field needs at least one active option"] };
  }
  return {};
}

async function checkGroup(db: DbOrTx, entityType: string, groupId: string | null | undefined) {
  if (!groupId) return;
  const [group] = await db
    .select({ id: propertyGroups.id })
    .from(propertyGroups)
    .where(and(eq(propertyGroups.id, groupId), eq(propertyGroups.entityType, entityType)));
  if (!group) throw validationError({ groupId: ["Choose a group of this record type"] });
}

function throwIssues(issues: Record<string, string[]>) {
  if (Object.keys(issues).length > 0) throw validationError(issues);
}

// ── Create and update ────────────────────────────────────────────────────

export async function createCustomField(
  ctx: ServiceContext,
  entityType: string,
  input: CustomFieldInput,
): Promise<CustomFieldDefinition> {
  const user = requireAdmin(ctx);
  const entity = customFieldEntity(entityType);
  const options = hasOptions(input.type) ? (input.options ?? []) : [];
  const validation = input.validation ?? {};
  throwIssues({
    ...optionIssues(input.type, options, input.isRequired ?? false),
    ...validationIssues(input.type, validation),
    ...(input.isSearchable && !isSearchableType(input.type)
      ? { isSearchable: ["Only text, email, phone and URL fields can be searchable"] }
      : {}),
  });
  return ctx.db.transaction(async (tx) => {
    await checkGroup(tx, entity, input.groupId);
    const [existing] = await tx
      .select({ id: customFieldDefinitions.id })
      .from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.entityType, entity), eq(customFieldDefinitions.key, input.key)));
    if (existing) {
      const message = "A field with this key exists (archived fields keep their key)";
      throw new AppError(409, "conflict", message, { key: [message] });
    }
    const [last] = await tx
      .select({ order: max(customFieldDefinitions.displayOrder) })
      .from(customFieldDefinitions)
      .where(eq(customFieldDefinitions.entityType, entity));
    const [row] = await tx
      .insert(customFieldDefinitions)
      .values({
        entityType: entity,
        key: input.key,
        label: input.label,
        description: input.description ?? null,
        type: input.type,
        options,
        validation,
        isRequired: input.isRequired ?? false,
        isFilterable: input.isFilterable ?? true,
        isSearchable: input.isSearchable ?? false,
        isVisibleInTable: input.isVisibleInTable ?? false,
        groupId: input.groupId ?? null,
        displayOrder: input.displayOrder ?? (last?.order ?? -1) + 1,
        createdBy: user.id,
      })
      .returning();
    await audit(tx, ctx, {
      action: "create",
      entityType: "custom_field",
      entityId: row!.id,
      changes: { entityType: entity, key: row!.key, label: row!.label, type: row!.type },
    });
    return toDefinition(row!);
  });
}

const emptyValueSql = (column: unknown, key: string) =>
  sql`(${column} ? ${key}::text and ${column} -> ${key}::text not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb))`;

/** Records (deleted ones included) holding a non-empty value of the field. */
async function recordsHolding(db: DbOrTx, entityType: CustomFieldEntity, key: string): Promise<number> {
  const table = SHAREABLE_TABLES[entityType];
  const result = await db.execute<{ count: number }>(
    sql`select count(*)::int as count from ${table} where ${emptyValueSql(table.customFields, key)}`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

/** Records holding an option value (deleted ones included). */
async function recordsHoldingOption(
  db: DbOrTx,
  entityType: CustomFieldEntity,
  key: string,
  value: string,
): Promise<number> {
  const table = SHAREABLE_TABLES[entityType];
  const result = await db.execute<{ count: number }>(sql`
    select count(*)::int as count from ${table}
    where ${table.customFields} @> ${JSON.stringify({ [key]: value })}::jsonb
       or ${table.customFields} @> ${JSON.stringify({ [key]: [value] })}::jsonb`);
  return Number(result.rows[0]?.count ?? 0);
}

/** Records whose text is longer than `limit` characters. */
async function recordsTooLong(db: DbOrTx, entityType: CustomFieldEntity, key: string, limit: number) {
  const table = SHAREABLE_TABLES[entityType];
  const result = await db.execute<{ count: number }>(sql`
    select count(*)::int as count from ${table}
    where jsonb_typeof(${table.customFields} -> ${key}::text) = 'string'
      and char_length(${table.customFields} ->> ${key}::text) > ${limit}::int`);
  return Number(result.rows[0]?.count ?? 0);
}

const RULES_PATH = "$.groups[*].rules[*] ? (@.field == $f)";

function rulesOn(filters: unknown, fieldKey: string): FilterRule[] {
  const parsed = filterStateSchema.safeParse(filters);
  if (!parsed.success) return [];
  return parsed.data.groups.flatMap((group) => group.rules.filter((rule) => rule.field === fieldKey));
}

/** Saved views of the type that filter on, show or sort by the field. */
async function viewsUsing(db: DbOrTx, entityType: string, fieldKey: string) {
  return db
    .select({ id: savedViews.id, name: savedViews.name, filters: savedViews.filters })
    .from(savedViews)
    .where(
      and(
        eq(savedViews.entityType, entityType),
        sql`(jsonb_path_exists(${savedViews.filters}, ${RULES_PATH}::jsonpath, jsonb_build_object('f', ${fieldKey}::text))
          or ${savedViews.columns} @> ${JSON.stringify([{ key: fieldKey }])}::jsonb
          or ${savedViews.sort} ->> 'field' = ${fieldKey}::text)`,
      ),
    )
    .orderBy(asc(savedViews.name));
}

/** Active dynamic segments (contacts) whose filters use the field. */
async function segmentsUsing(db: DbOrTx, entityType: string, fieldKey: string) {
  if (entityType !== "contact") return [];
  return db
    .select({ id: segments.id, name: segments.name, filters: segments.filters })
    .from(segments)
    .where(
      and(
        isNull(segments.deletedAt),
        eq(segments.type, "dynamic"),
        sql`jsonb_path_exists(coalesce(${segments.filters}, '{}'::jsonb), ${RULES_PATH}::jsonpath, jsonb_build_object('f', ${fieldKey}::text))`,
      ),
    )
    .orderBy(asc(segments.name));
}

/** Active forms (contacts) that write an answer into the field. */
async function formsUsing(db: DbOrTx, entityType: string, key: string): Promise<number> {
  if (entityType !== "contact") return 0;
  const targets = [customKey(key), `customFields.${key}`];
  const result = await db.execute<{ count: number }>(sql`
    select count(*)::int as count from ${forms}
    where ${forms.deletedAt} is null
      and exists (select 1 from jsonb_each_text(${forms.contactMapping}) m where m.value = any(${sql.param(targets)}::text[]))`);
  return Number(result.rows[0]?.count ?? 0);
}

/** `GET /metadata/custom-fields/{id}/usage`: what a change or archive would affect. */
export async function customFieldUsage(ctx: ServiceContext, id: string): Promise<CustomFieldUsage> {
  requireAdmin(ctx);
  const row = await loadDefinition(ctx.db, id);
  const entity = customFieldEntity(row.entityType);
  const fieldKey = customKey(row.key);
  const [recordCount, views, segmentRows, formCount] = await Promise.all([
    recordsHolding(ctx.db, entity, row.key),
    viewsUsing(ctx.db, entity, fieldKey),
    segmentsUsing(ctx.db, entity, fieldKey),
    formsUsing(ctx.db, entity, row.key),
  ]);
  return { recordCount, savedViews: views.length, segments: segmentRows.length, forms: formCount };
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Why the field cannot change from its type to `target`; empty when it can. */
async function typeChangeBlockers(
  db: DbOrTx,
  row: CustomFieldRow,
  target: CustomFieldType,
  targetValidation: FieldValidation,
): Promise<string[]> {
  const entity = row.entityType as CustomFieldEntity;
  const blockers: string[] = [];
  const holding = await recordsHolding(db, entity, row.key);
  if (holding > 0 && !typeChangeKeepsValues(row.type, target)) {
    blockers.push(
      `${plural(holding, "record")} (deleted ones included) ${holding === 1 ? "holds" : "hold"} a value. A field with values can't change from ${row.type} to ${target}; create a new field instead.`,
    );
  } else if (holding > 0) {
    const limit = maxTextLength(target, targetValidation);
    const tooLong = limit === null ? 0 : await recordsTooLong(db, entity, row.key, limit);
    if (tooLong > 0) {
      blockers.push(
        `${plural(tooLong, "record")} ${tooLong === 1 ? "holds" : "hold"} text longer than ${limit} characters, the limit for ${target}.`,
      );
    }
  }
  const fieldKey = customKey(row.key);
  const probe = { key: fieldKey, label: row.label, kind: target };
  const check = (kind: string, name: string, filters: unknown) => {
    for (const rule of rulesOn(filters, fieldKey)) {
      const problem = ruleProblem(probe, rule);
      if (problem) {
        blockers.push(
          `${kind} "${name}" filters on this field in a way ${target} fields can't: ${problem}. Change that filter first.`,
        );
        return;
      }
    }
  };
  for (const view of await viewsUsing(db, entity, fieldKey)) check("Saved view", view.name, view.filters);
  for (const segment of await segmentsUsing(db, entity, fieldKey))
    check("Segment", segment.name, segment.filters);
  return blockers;
}

/** `PATCH /metadata/custom-fields/{id}`. */
export async function updateCustomField(
  ctx: ServiceContext,
  id: string,
  patch: CustomFieldPatch,
): Promise<CustomFieldDefinition> {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const initial = await loadDefinition(tx, id);
    // Waits for record writes that validated against the current definition.
    await lockDefinitionsExclusive(tx, initial.entityType);
    const row = await loadDefinition(tx, id, true);
    if (patch.key !== undefined && patch.key !== row.key) {
      throw validationError({ key: ["The key of a field can't change"] });
    }
    const type = patch.type ?? row.type;
    const validation = patch.validation ?? row.validation;
    const isRequired = patch.isRequired ?? row.isRequired;
    const isSearchable = patch.isSearchable ?? row.isSearchable;
    const options = hasOptions(type) ? (patch.options ?? row.options) : [];
    throwIssues({
      ...(patch.options !== undefined || patch.type !== undefined || patch.isRequired !== undefined
        ? optionIssues(type, options, isRequired)
        : {}),
      ...(patch.validation !== undefined || patch.type !== undefined
        ? validationIssues(type, validation)
        : {}),
      ...(isSearchable && !isSearchableType(type)
        ? {
            isSearchable: [
              "Only text, email, phone and URL fields can be searchable. Turn off search first.",
            ],
          }
        : {}),
    });
    await checkGroup(tx, row.entityType, patch.groupId);

    if (type !== row.type) {
      const blockers = await typeChangeBlockers(tx, row, type, validation);
      if (blockers.length > 0) throw validationError({ type: blockers }, "This field's type can't change");
    }
    if (hasOptions(row.type)) {
      const kept = new Set(options.map((option) => option.value));
      const removed = row.options.filter((option) => !kept.has(option.value));
      const inUse: string[] = [];
      for (const option of removed) {
        const count = await recordsHoldingOption(
          tx,
          row.entityType as CustomFieldEntity,
          row.key,
          option.value,
        );
        if (count > 0) {
          inUse.push(
            `The option "${option.label}" is used by ${plural(count, "record")} (deleted ones included). Archive it instead of removing it.`,
          );
        }
      }
      if (inUse.length > 0) throw validationError({ options: inUse });
    }

    const changes: Partial<typeof customFieldDefinitions.$inferInsert> = {
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.type !== undefined ? { type } : {}),
      ...(patch.options !== undefined || patch.type !== undefined ? { options } : {}),
      ...(patch.validation !== undefined ? { validation } : {}),
      ...(patch.isRequired !== undefined ? { isRequired } : {}),
      ...(patch.isFilterable !== undefined ? { isFilterable: patch.isFilterable } : {}),
      ...(patch.isSearchable !== undefined ? { isSearchable } : {}),
      ...(patch.isVisibleInTable !== undefined ? { isVisibleInTable: patch.isVisibleInTable } : {}),
      ...(patch.groupId !== undefined ? { groupId: patch.groupId } : {}),
      ...(patch.displayOrder !== undefined ? { displayOrder: patch.displayOrder } : {}),
    };
    const changed = diff(row as unknown as Record<string, unknown>, changes as Record<string, unknown>);
    if (Object.keys(changed).length === 0) return toDefinition(row);
    const [updated] = await tx
      .update(customFieldDefinitions)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(customFieldDefinitions.id, id))
      .returning();
    await audit(tx, ctx, { action: "update", entityType: "custom_field", entityId: id, changes: changed });
    if (row.isSearchable !== updated!.isSearchable || (updated!.isSearchable && row.type !== updated!.type)) {
      await refreshSearchText(tx, row.entityType as RecordType);
    }
    return toDefinition(updated!);
  });
}

/** `POST /metadata/custom-fields/{id}/archive` and `/unarchive`. Values stay stored. */
export async function setCustomFieldArchived(
  ctx: ServiceContext,
  id: string,
  archived: boolean,
): Promise<CustomFieldDefinition> {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const row = await loadDefinition(tx, id, true);
    if (row.isArchived === archived) return toDefinition(row);
    const [updated] = await tx
      .update(customFieldDefinitions)
      .set({ isArchived: archived, updatedAt: new Date() })
      .where(eq(customFieldDefinitions.id, id))
      .returning();
    await audit(tx, ctx, {
      action: archived ? "archive" : "unarchive",
      entityType: "custom_field",
      entityId: id,
      changes: { isArchived: [!archived, archived] },
    });
    if (row.isSearchable) await refreshSearchText(tx, row.entityType as RecordType);
    return toDefinition(updated!);
  });
}

// ── Groups ───────────────────────────────────────────────────────────────

const toGroup = (row: typeof propertyGroups.$inferSelect): PropertyGroup => ({
  id: row.id,
  entityType: row.entityType as RecordType,
  name: row.name,
  displayOrder: row.displayOrder,
});

const groupConflict = () => {
  const message = "A group with this name exists";
  return new AppError(409, "conflict", message, { name: [message] });
};

async function groupNameTaken(db: DbOrTx, entityType: string, name: string, exceptId?: string) {
  const rows = await db
    .select({ id: propertyGroups.id })
    .from(propertyGroups)
    .where(
      and(
        eq(propertyGroups.entityType, entityType),
        sql`lower(${propertyGroups.name}) = lower(${name}::text)`,
      ),
    );
  return rows.some((row) => row.id !== exceptId);
}

export async function listGroups(ctx: ServiceContext, entityType: string): Promise<PropertyGroup[]> {
  const type = recordTypeOf(entityType);
  requireAnyScope(ctx, ["metadata:read"]);
  const rows = await ctx.db
    .select()
    .from(propertyGroups)
    .where(eq(propertyGroups.entityType, type))
    .orderBy(asc(propertyGroups.displayOrder), asc(propertyGroups.name));
  return rows.map(toGroup);
}

export async function createGroup(
  ctx: ServiceContext,
  entityType: string,
  input: PropertyGroupInput,
): Promise<PropertyGroup> {
  requireAdmin(ctx);
  const type = recordTypeOf(entityType);
  return ctx.db.transaction(async (tx) => {
    if (await groupNameTaken(tx, type, input.name)) throw groupConflict();
    const [last] = await tx
      .select({ order: max(propertyGroups.displayOrder) })
      .from(propertyGroups)
      .where(eq(propertyGroups.entityType, type));
    const [row] = await tx
      .insert(propertyGroups)
      .values({
        entityType: type,
        name: input.name,
        displayOrder: input.displayOrder ?? (last?.order ?? -1) + 1,
      })
      .returning();
    await audit(tx, ctx, {
      action: "create",
      entityType: "property_group",
      entityId: row!.id,
      changes: { entityType: type, name: row!.name },
    });
    return toGroup(row!);
  });
}

async function loadGroup(db: DbOrTx, id: string) {
  const [row] = await db.select().from(propertyGroups).where(eq(propertyGroups.id, id));
  if (!row || (row.entityType === "deal" && !(await moduleEnabled("deals", db))))
    throw notFound("This group no longer exists");
  return row;
}

export async function updateGroup(
  ctx: ServiceContext,
  id: string,
  patch: Partial<PropertyGroupInput>,
): Promise<PropertyGroup> {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const row = await loadGroup(tx, id);
    if (patch.name !== undefined && (await groupNameTaken(tx, row.entityType, patch.name, id)))
      throw groupConflict();
    const changes = {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.displayOrder !== undefined ? { displayOrder: patch.displayOrder } : {}),
    };
    const changed = diff(row, changes);
    if (Object.keys(changed).length === 0) return toGroup(row);
    const [updated] = await tx
      .update(propertyGroups)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(propertyGroups.id, id))
      .returning();
    await audit(tx, ctx, { action: "update", entityType: "property_group", entityId: id, changes: changed });
    return toGroup(updated!);
  });
}

/** Deletes a group; its fields stay, without group. */
export async function deleteGroup(ctx: ServiceContext, id: string): Promise<void> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const row = await loadGroup(tx, id);
    await tx.delete(propertyGroups).where(eq(propertyGroups.id, id));
    await audit(tx, ctx, {
      action: "delete",
      entityType: "property_group",
      entityId: id,
      changes: { name: row.name },
    });
  });
}

/** `PUT /metadata/{entityType}/groups/order`: groups take the position of their id in `ids`. */
export async function reorderGroups(
  ctx: ServiceContext,
  entityType: string,
  ids: string[],
): Promise<PropertyGroup[]> {
  requireAdmin(ctx);
  const type = recordTypeOf(entityType);
  await ctx.db.transaction(async (tx) => {
    if (ids.length > 0) {
      const rows = await tx
        .select({ id: propertyGroups.id })
        .from(propertyGroups)
        .where(and(eq(propertyGroups.entityType, type), inArray(propertyGroups.id, ids)));
      if (rows.length !== new Set(ids).size)
        throw validationError({ ids: ["Use the ids of this record type's groups"] });
    }
    for (const [index, id] of ids.entries()) {
      await tx
        .update(propertyGroups)
        .set({ displayOrder: index, updatedAt: new Date() })
        .where(eq(propertyGroups.id, id));
    }
    await audit(tx, ctx, {
      action: "reorder",
      entityType: "property_group",
      changes: { entityType: type, ids },
    });
  });
  return listGroups(ctx, type);
}
