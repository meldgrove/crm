import type { ImportField } from "@crm/shared/api/imports";

/** CSV column name → field id. Columns that are not mapped are ignored. */
export type ColumnMapping = Record<string, string>;

/** Lowercase letters and digits only: "E-Mail", "e_mail" and "Email " all become "email". */
export function normalizeHeader(value: string): string {
  return value
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Other common column names of core fields (English and German). */
const ALIASES: Record<string, string[]> = {
  externalId: ["sourceid", "recordid", "hsobjectid", "datensatzid"],
  organizationExternalId: ["companyid", "organizationid", "associatedcompanyids", "organisationsid"],
  parentExternalId: ["parentcompanyid", "parentorganizationid"],
  contactExternalIds: ["contactid", "contactids", "associatedcontactids", "kontaktids"],
  firstName: ["first", "givenname", "forename", "vorname"],
  lastName: ["last", "surname", "familyname", "nachname", "familienname"],
  email: ["emailaddress", "mail", "emailadresse"],
  additionalEmails: ["otheremails", "weitereemails"],
  phone: ["telephone", "tel", "telefon", "telefonnummer"],
  mobile: ["mobilephone", "cell", "cellphone", "handy", "mobil", "mobiltelefon"],
  jobTitle: ["position", "funktion"],
  salutation: ["anrede"],
  addressStreet: ["street", "strasse", "address"],
  addressPostalCode: ["zip", "zipcode", "postcode", "plz", "postleitzahl"],
  addressCity: ["city", "town", "stadt", "ort"],
  addressRegion: ["state", "region", "bundesland"],
  addressCountry: ["country", "land"],
  website: ["web", "url", "homepage", "webseite"],
  birthday: ["birthdate", "dateofbirth", "geburtstag", "geburtsdatum"],
  notes: ["note", "notizen", "notiz"],
  tags: ["schlagworter", "schlagwoerter"],
  ownerId: ["owner", "owneremail", "verantwortlich"],
  teamId: ["team"],
  organizationId: ["organization", "organisation", "company", "firma"],
  name: ["organizationname", "companyname"],
  title: ["dealname", "titel"],
  amount: ["value", "betrag", "wert"],
};

/** The names a column could use for a field: its label, its id, its custom key, aliases. */
function namesOf(field: ImportField): string[] {
  const names = [field.label, field.id];
  if (field.id.startsWith("custom.")) names.push(field.id.slice("custom.".length));
  return [...new Set(names.map(normalizeHeader).filter(Boolean))];
}

/**
 * Maps CSV columns to fields by label or id (not case-sensitive, ignoring
 * spaces and punctuation), then by common aliases. A column whose name fits
 * several fields stays unmapped, and each field gets at most one column
 * (the first that fits).
 */
export function autoMap(headers: readonly string[], fields: readonly ImportField[]): ColumnMapping {
  const exact = new Map<string, string[]>();
  for (const field of fields) {
    for (const name of namesOf(field)) exact.set(name, [...(exact.get(name) ?? []), field.id]);
  }
  const ids = new Set(fields.map((field) => field.id));
  const alias = new Map<string, string[]>();
  for (const [id, names] of Object.entries(ALIASES)) {
    if (!ids.has(id)) continue;
    for (const name of names) alias.set(name, [...(alias.get(name) ?? []), id]);
  }
  const mapping: ColumnMapping = {};
  const used = new Set<string>();
  for (const header of headers) {
    const key = normalizeHeader(header);
    if (!key) continue;
    const candidates = [...new Set(exact.get(key) ?? alias.get(key) ?? [])];
    if (candidates.length !== 1) continue;
    const [id] = candidates as [string];
    if (used.has(id)) continue;
    used.add(id);
    mapping[header] = id;
  }
  return mapping;
}

/** Required fields without a column, and groups (at least one of) without any. */
export function missingRequired(
  mapping: ColumnMapping,
  fields: readonly ImportField[],
  requiredGroups: readonly string[][],
): { fields: ImportField[]; groups: ImportField[][] } {
  const mapped = new Set(Object.values(mapping));
  const byId = new Map(fields.map((field) => [field.id, field]));
  return {
    fields: fields.filter((field) => field.required && !mapped.has(field.id)),
    groups: requiredGroups
      .filter((group) => !group.some((id) => mapped.has(id)))
      .map((group) => group.map((id) => byId.get(id)).filter((field): field is ImportField => !!field)),
  };
}
