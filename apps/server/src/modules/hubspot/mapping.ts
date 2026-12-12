import type { HubSpotObject } from "@crm/shared/api/hubspot";
import type { ContactCreate } from "@crm/shared/api/contacts";
import type { OrganizationCreate } from "@crm/shared/api/organizations";
import { sha256 } from "../../core/crypto";
import type { HubSpotRecord } from "./client";

const common = {
  city: "addressCity",
  state: "addressRegion",
  zip: "addressPostalCode",
  country: "addressCountry",
  phone: "phone",
  website: "website",
} as const;
const fields = {
  contacts: {
    ...common,
    firstname: "firstName",
    lastname: "lastName",
    salutation: "salutation",
    mobilephone: "mobile",
    jobtitle: "jobTitle",
    hs_linkedin_url: "linkedinUrl",
    date_of_birth: "birthday",
  },
  companies: {
    ...common,
    email: "email",
    name: "name",
    industry: "industry",
    type: "type",
    numberofemployees: "size",
    description: "description",
    hs_logo_url: "logoUrl",
  },
} satisfies {
  contacts: Record<string, keyof ContactCreate>;
  companies: Record<string, keyof OrganizationCreate>;
};
const shared = ["hubspot_owner_id", "address", "address2"];
export const standardProperties: Record<HubSpotObject, string[]> = {
  companies: [...Object.keys(fields.companies), ...shared, "domain"],
  contacts: [
    ...Object.keys(fields.contacts),
    ...shared,
    "email",
    "hs_additional_emails",
    "hs_email_optout",
    "hs_email_hard_bounce_reason",
  ],
};

// The key stays stable when an admin renames a property. A suffix keeps long
// names and names with punctuation distinct, including across portals.
export function extraKey(hubId: string, name: string) {
  return `hubspot_${name
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .slice(0, 39)}_${sha256(`${hubId}:${name}`).slice(0, 16)}`;
}

export function addresses({ properties: p }: HubSpotRecord) {
  return [
    ...new Set(
      [p.email, ...(p.hs_additional_emails ?? "").split(";")]
        .map((e) => e?.trim().toLowerCase())
        .filter((e): e is string => !!e),
    ),
  ];
}

function empty(value: unknown) {
  return value == null || value === "" || (Array.isArray(value) && value.length === 0);
}

export type Current = {
  customFields: Record<string, unknown>;
  email: string | null;
  additionalEmails?: string[];
} & Record<string, unknown>;

/** Only submit gaps. In particular an existing primary address, owner, 0
 * or false in a custom field must survive every re-run. */
export function valuesFor(
  object: HubSpotObject,
  row: HubSpotRecord,
  hubId: string,
  extras: string[],
  ownerId: string,
  current?: Current,
) {
  const p = row.properties;
  const values: Record<string, unknown> = {};
  function put(key: string, value: unknown) {
    if (!empty(value) && empty(current?.[key])) values[key] = value;
  }
  for (const [name, key] of Object.entries(fields[object])) put(key, p[name]?.trim());
  put("ownerId", ownerId);
  put("addressStreet", [p.address?.trim(), p.address2?.trim()].filter(Boolean).join("\n"));
  if (object === "companies") {
    if (!values.website) put("website", p.domain?.trim());
    if (!values.name) put("name", p.domain?.trim() || `HubSpot #${row.id}`);
  } else {
    const emails = addresses(row);
    const primary = current?.email || emails[0];
    put("email", primary);
    put(
      "additionalEmails",
      emails.filter((email) => email !== primary),
    );
    if (!current) {
      values.source = "HubSpot";
      if (!values.firstName && !values.lastName) values.lastName = emails[0] || `HubSpot #${row.id}`;
    }
  }
  const custom: Record<string, string> = {};
  for (const name of extras) {
    const key = extraKey(hubId, name);
    const value = p[name]?.trim();
    if (value && empty(current?.customFields[key])) custom[key] = value;
  }
  if (Object.keys(custom).length) values.customFields = custom;
  return values;
}
