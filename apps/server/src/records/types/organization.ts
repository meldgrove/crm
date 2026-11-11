import { sql } from "drizzle-orm";
import { organizations } from "../../db/schema";
import {
  lifecycleFields,
  ownershipFields,
  type CoreFieldDefinition,
  type RecordTypeDefinition,
} from "../definition";

type TextColumn =
  | "legalName"
  | "type"
  | "industry"
  | "size"
  | "addressStreet"
  | "addressPostalCode"
  | "addressCity"
  | "addressRegion"
  | "addressCountry";

/** A plain text field, editable in lists and on the record page. */
function text(key: TextColumn, label: string, extra: { defaultVisible?: boolean } = {}): CoreFieldDefinition {
  return { key, label, kind: "text", sql: organizations[key], editable: true, ...extra };
}

export const organizationType: RecordTypeDefinition = {
  type: "organization",
  table: organizations,
  noun: { one: "organization", other: "organizations" },
  scopes: { read: "organizations:read", write: "organizations:write" },
  defaultSort: { field: "name", direction: "asc" },
  customFields: true,
  fields: [
    {
      key: "name",
      label: "Name",
      kind: "text",
      sql: organizations.name,
      primary: true,
      editable: true,
      required: true,
    },
    text("legalName", "Legal name"),
    text("type", "Type", { defaultVisible: true }),
    text("industry", "Industry"),
    text("size", "Size"),
    {
      key: "website",
      label: "Website",
      kind: "url",
      sql: organizations.website,
      editable: true,
      defaultVisible: true,
    },
    { key: "email", label: "Email", kind: "email", sql: organizations.email, editable: true },
    { key: "phone", label: "Phone", kind: "phone", sql: organizations.phone, editable: true },
    {
      key: "parentId",
      label: "Parent organization",
      description: "The organization this one belongs to. A deleted parent counts as none.",
      kind: "relation",
      input: true,
      relation: {
        entityType: "organization",
        // The alias hides the outer table's name, so `organizations.parent_id` is the listed row's.
        from: sql`organizations r`,
        where: sql`r.id = ${organizations.parentId}`,
        label: sql`r.name`,
      },
    },
    text("addressStreet", "Street"),
    text("addressPostalCode", "Postal code"),
    text("addressCity", "City", { defaultVisible: true }),
    text("addressRegion", "Region"),
    text("addressCountry", "Country"),
    { key: "logoUrl", label: "Logo URL", kind: "url", sql: organizations.logoUrl, input: true },
    {
      key: "description",
      label: "Description",
      kind: "textarea",
      sql: organizations.description,
      editable: true,
    },
    {
      key: "tags",
      label: "Tags",
      kind: "tags",
      sql: organizations.tags,
      editable: true,
      defaultVisible: true,
    },
    ...ownershipFields(organizations),
    ...lifecycleFields(organizations),
  ],
};
