import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { accessLevel, grantPrincipalType } from "./enums";
import { users } from "./auth";

/**
 * Explicit sharing of one record. A team grant without principal id shares the
 * record with the whole organization.
 */
export const objectGrants = pgTable(
  "object_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    principalType: grantPrincipalType("principal_type").notNull(),
    principalId: uuid("principal_id"),
    level: accessLevel("level").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_object_grants_unique").on(
      table.entityType,
      table.entityId,
      table.principalType,
      sql`coalesce(${table.principalId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index("idx_object_grants_principal").on(table.principalType, table.principalId),
    index("idx_object_grants_entity").on(table.entityType, table.entityId),
  ],
);

/**
 * Field-level write restrictions. When a field has rows here, only the listed
 * roles and teams (and administrators) may change its value.
 */
export const fieldPermissions = pgTable(
  "field_permissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(),
    /** Core field key or `custom.<key>`. */
    fieldKey: text("field_key").notNull(),
    principalType: text("principal_type", { enum: ["role", "team"] }).notNull(),
    /** A role name or a team id. */
    principalId: text("principal_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_field_permissions_unique").on(
      table.entityType,
      table.fieldKey,
      table.principalType,
      table.principalId,
    ),
  ],
);
