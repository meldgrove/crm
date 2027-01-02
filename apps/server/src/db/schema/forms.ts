import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { teams } from "./identity";
import { contacts } from "./contacts";
import { timestamps, newestFirst } from "./columns";

export const FORM_FIELD_TYPES = [
  "short_text",
  "long_text",
  "email",
  "phone",
  "number",
  "date",
  "single_choice",
  "multiple_choice",
  "dropdown",
  "checkbox",
] as const;

export type FormField = {
  id: string;
  type: (typeof FORM_FIELD_TYPES)[number];
  label: string;
  description?: string;
  required: boolean;
  /** `removed`: taken out of the question after people chose it; kept to label their answers. */
  options?: { value: string; label: string; removed?: boolean }[];
  /** Taken out of the form after people answered it; kept so their answers stay readable. */
  removed?: boolean;
};

/** Where an answer goes when submissions create or link contacts: a contact field per form field id. */
export type FormContactMapping = Record<string, string>;

export const forms = pgTable(
  "forms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description"),
    slug: text("slug").notNull(),
    status: text("status", { enum: ["draft", "published", "closed"] })
      .notNull()
      .default("draft"),
    locale: text("locale").notNull().default("en"),
    fields: jsonb("fields").$type<FormField[]>().notNull().default([]),
    /** `none` stores submissions only; `contact` also creates or links a contact. */
    contactMode: text("contact_mode", { enum: ["none", "contact"] })
      .notNull()
      .default("none"),
    contactMapping: jsonb("contact_mapping").$type<FormContactMapping>().notNull().default({}),
    /** Tags added to contacts created from this form. */
    contactTags: text("contact_tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    captcha: boolean("captcha").notNull().default(true),
    successMessage: text("success_message"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    ...timestamps(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("idx_forms_slug_active")
      .on(table.slug)
      .where(sql`${table.deletedAt} is null`),
  ],
);

export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    formId: uuid("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** `matched` links an existing contact by an email address nobody proved. */
    contactOutcome: text("contact_outcome", { enum: ["created", "matched"] }),
    locale: text("locale").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_form_submissions_form").on(table.formId, newestFirst(table.createdAt))],
);
