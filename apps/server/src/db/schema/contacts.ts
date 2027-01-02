import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { emailStatus } from "./enums";
import { users } from "./auth";
import { teams } from "./identity";
import { organizations } from "./organizations";
import { attribution, recordLifecycle, searchText, timestamps } from "./columns";

/**
 * How many characters of a name the indexes hold. First and last name
 * together can be longer than an index entry may be (2,704 bytes), and
 * PostgreSQL would then refuse to save the contact. This many always fit, at
 * four bytes each. Names that differ only later sort by the rest.
 */
const INDEXED_NAME = sql.raw("660");
export const indexedName = (name: SQL): SQL => sql`left(${name}, ${INDEXED_NAME})`;

/**
 * SQL: `crm_fold(concat_ws(' ', a, b))`, spelled so that an index can hold it
 * (PostgreSQL takes no concat_ws there).
 */
export const foldedName = (a: SQLWrapper, b: SQLWrapper): SQL =>
  sql`crm_fold(case when ${a} is null then coalesce(${b}, '') when ${b} is null then ${a} else ${a} || ' ' || ${b} end)`;

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    salutation: text("salutation"),
    /** Primary email address, lowercase. Unique among active contacts. */
    email: text("email"),
    additionalEmails: text("additional_emails")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    phone: text("phone"),
    mobile: text("mobile"),
    jobTitle: text("job_title"),
    addressStreet: text("address_street"),
    addressPostalCode: text("address_postal_code"),
    addressCity: text("address_city"),
    addressRegion: text("address_region"),
    addressCountry: text("address_country"),
    website: text("website"),
    linkedinUrl: text("linkedin_url"),
    avatarUrl: text("avatar_url"),
    birthday: date("birthday"),
    notes: text("notes"),
    /** How the contact got into the CRM, e.g. `import`, `form`, `email`. */
    source: text("source"),
    /** Created automatically (e.g. from a logged email) and not yet reviewed. */
    autoCreated: boolean("auto_created").notNull().default(false),
    emailStatus: emailStatus("email_status").notNull().default("active"),
    emailStatusChangedAt: timestamp("email_status_changed_at", { withTimezone: true }),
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
    check(
      "contacts_has_name",
      sql`coalesce(nullif(trim(${table.firstName}), ''), nullif(trim(${table.lastName}), '')) is not null`,
    ),
    uniqueIndex("idx_contacts_email_active")
      .on(table.email)
      .where(sql`${table.deletedAt} is null and ${table.email} is not null`),
    index("idx_contacts_name")
      .on(table.lastName, table.firstName)
      .where(sql`${table.deletedAt} is null`),
    // The default sort of the contact list (contactNameSql in records/types/contact.ts).
    index("idx_contacts_sort_name")
      .on(
        indexedName(
          sql`lower(nullif(trim(coalesce(${table.firstName}, '') || ' ' || coalesce(${table.lastName}, '')), ''))`,
        ),
        table.id,
      )
      .where(sql`${table.deletedAt} is null`),
    // Global search: names that start with the query, in either order (modules/search/service.ts).
    index("idx_contacts_first_last").using(
      "btree",
      sql`${indexedName(foldedName(table.firstName, table.lastName))} text_pattern_ops`,
    ),
    index("idx_contacts_last_first").using(
      "btree",
      sql`${indexedName(foldedName(table.lastName, table.firstName))} text_pattern_ops`,
    ),
    index("idx_contacts_search").using("gin", sql`${table.searchText} gin_trgm_ops`),
    index("idx_contacts_updated")
      .on(table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    // Also counts, and the start page: a person's records, last changed first.
    index("idx_contacts_owner")
      .on(table.ownerId, table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    index("idx_contacts_team").on(table.teamId),
    index("idx_contacts_tags").using("gin", table.tags),
    index("idx_contacts_additional_emails").using("gin", table.additionalEmails),
    index("idx_contacts_custom").using("gin", table.customFields),
  ],
);

/** A contact's affiliation with an organization, with a role label. */
export const contactOrganizations = pgTable(
  "contact_organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    role: text("role"),
    isPrimary: boolean("is_primary").notNull().default(false),
    startDate: date("start_date"),
    endDate: date("end_date"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_contact_organizations_unique").on(table.contactId, table.organizationId),
    uniqueIndex("idx_contact_organizations_primary")
      .on(table.contactId)
      .where(sql`${table.isPrimary}`),
    index("idx_contact_organizations_org").on(table.organizationId),
  ],
);
