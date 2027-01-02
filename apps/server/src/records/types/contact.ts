import { sql } from "drizzle-orm";
import { contacts } from "../../db/schema";
import { indexedName } from "../../db/schema/contacts";
import { lifecycleFields, ownershipFields, type RecordTypeDefinition } from "../definition";

/**
 * The display name of a contact: first and last name. Without concat_ws,
 * which PostgreSQL doesn't accept in an index: idx_contacts_sort_name holds
 * the sort expression below and has to match it exactly.
 */
export const contactNameSql = sql<string>`nullif(trim(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '')), '')`;

export const contactType: RecordTypeDefinition = {
  type: "contact",
  table: contacts,
  noun: { one: "contact", other: "contacts" },
  scopes: { read: "contacts:read", write: "contacts:write" },
  defaultSort: { field: "name", direction: "asc" },
  customFields: true,
  fields: [
    {
      key: "name",
      label: "Name",
      kind: "text",
      sql: contactNameSql,
      primary: true,
      // The index holds the start of the name; the rest decides between equal ones.
      sortSql: [indexedName(sql`lower(${contactNameSql})`), sql`lower(${contactNameSql})`],
      neverNull: true,
    },
    { key: "firstName", label: "First name", kind: "text", sql: contacts.firstName, editable: true },
    { key: "lastName", label: "Last name", kind: "text", sql: contacts.lastName, editable: true },
    { key: "salutation", label: "Salutation", kind: "text", sql: contacts.salutation, editable: true },
    {
      key: "email",
      label: "Email",
      kind: "email",
      sql: contacts.email,
      editable: true,
      defaultVisible: true,
    },
    {
      key: "additionalEmails",
      label: "Additional emails",
      kind: "text_list",
      sql: contacts.additionalEmails,
      input: true,
    },
    {
      key: "phone",
      label: "Phone",
      kind: "phone",
      sql: contacts.phone,
      editable: true,
      defaultVisible: true,
    },
    { key: "mobile", label: "Mobile", kind: "phone", sql: contacts.mobile, editable: true },
    {
      key: "jobTitle",
      label: "Job title",
      kind: "text",
      sql: contacts.jobTitle,
      editable: true,
      defaultVisible: true,
    },
    {
      key: "organizationId",
      label: "Organization",
      description: "The primary organization; filters match every linked organization.",
      kind: "relation",
      defaultVisible: true,
      input: true,
      relation: {
        entityType: "organization",
        from: sql`contact_organizations l join organizations r on r.id = l.organization_id`,
        where: sql`l.contact_id = ${contacts.id}`,
        label: sql`r.name`,
        orderBy: sql`l.is_primary desc, l.created_at, r.id`,
      },
    },
    { key: "addressStreet", label: "Street", kind: "text", sql: contacts.addressStreet, editable: true },
    {
      key: "addressPostalCode",
      label: "Postal code",
      kind: "text",
      sql: contacts.addressPostalCode,
      editable: true,
    },
    { key: "addressCity", label: "City", kind: "text", sql: contacts.addressCity, editable: true },
    { key: "addressRegion", label: "Region", kind: "text", sql: contacts.addressRegion, editable: true },
    { key: "addressCountry", label: "Country", kind: "text", sql: contacts.addressCountry, editable: true },
    { key: "website", label: "Website", kind: "url", sql: contacts.website, editable: true },
    { key: "linkedinUrl", label: "LinkedIn", kind: "url", sql: contacts.linkedinUrl, editable: true },
    { key: "birthday", label: "Birthday", kind: "date", sql: contacts.birthday, editable: true },
    { key: "notes", label: "Notes", kind: "textarea", sql: contacts.notes, editable: true },
    { key: "source", label: "Source", kind: "text", sql: contacts.source, editable: true },
    {
      key: "emailStatus",
      label: "Email status",
      kind: "select",
      sql: sql`${contacts.emailStatus}::text`,
      options: [
        { value: "active", label: "Active", color: "green", archived: false },
        { value: "unsubscribed", label: "Unsubscribed", color: "amber", archived: false },
        { value: "bounced", label: "Bounced", color: "red", archived: false },
        { value: "complained", label: "Complained", color: "red", archived: false },
      ],
    },
    { key: "autoCreated", label: "Created automatically", kind: "boolean", sql: contacts.autoCreated },
    { key: "tags", label: "Tags", kind: "tags", sql: contacts.tags, editable: true, defaultVisible: true },
    ...ownershipFields(contacts),
    ...lifecycleFields(contacts),
  ],
};
