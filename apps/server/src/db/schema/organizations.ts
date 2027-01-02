import { foreignKey, index, jsonb, pgTable, text, uuid, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { teams } from "./identity";
import { attribution, recordLifecycle, searchText, timestamps } from "./columns";

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    legalName: text("legal_name"),
    type: text("type"),
    industry: text("industry"),
    size: text("size"),
    website: text("website"),
    email: text("email"),
    phone: text("phone"),
    addressStreet: text("address_street"),
    addressPostalCode: text("address_postal_code"),
    addressCity: text("address_city"),
    addressRegion: text("address_region"),
    addressCountry: text("address_country"),
    logoUrl: text("logo_url"),
    description: text("description"),
    parentId: uuid("parent_id"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    ...attribution(),
    ...searchText(),
    ...recordLifecycle(),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      columns: [table.parentId],
      foreignColumns: [table.id],
      name: "organizations_parent_fk",
    }).onDelete("set null"),
    check(
      "organizations_parent_not_self",
      sql`${table.parentId} is null or ${table.parentId} <> ${table.id}`,
    ),
    index("idx_organizations_name")
      .on(table.name)
      .where(sql`${table.deletedAt} is null`),
    // The default sort of the organization list.
    index("idx_organizations_sort_name")
      .on(sql`lower(nullif(${table.name}, ''))`, table.id)
      .where(sql`${table.deletedAt} is null`),
    index("idx_organizations_search").using("gin", sql`${table.searchText} gin_trgm_ops`),
    index("idx_organizations_updated")
      .on(table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    // Also counts, and the start page: a person's records, last changed first.
    index("idx_organizations_owner")
      .on(table.ownerId, table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    index("idx_organizations_team").on(table.teamId),
    index("idx_organizations_parent").on(table.parentId),
    index("idx_organizations_tags").using("gin", table.tags),
    index("idx_organizations_custom").using("gin", table.customFields),
    index("idx_organizations_email").on(sql`lower(${table.email})`),
  ],
);
