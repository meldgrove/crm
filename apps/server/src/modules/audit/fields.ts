import type { RecordType } from "@crm/shared/entities";
import type { Locale } from "@crm/shared/locales";

/** What a referenced id points at. */
export type RefTarget = "user" | "team" | "organization" | "contact" | "deal" | "pipeline" | "stage";

export type FieldFormat =
  | { kind: "text" }
  /** Long text or HTML: shown as plain text, shortened. */
  | { kind: "longtext" }
  | { kind: "number" }
  | { kind: "currency" }
  | { kind: "boolean" }
  | { kind: "date" }
  | { kind: "datetime" }
  | { kind: "list" }
  | { kind: "enum"; options: Record<string, Labels> }
  | { kind: "ref"; target: RefTarget }
  | { kind: "refs"; target: RefTarget };

type Labels = Record<Locale, string>;
export type CoreField = { label: Labels; format: FieldFormat };

const text = { kind: "text" } as const;
const longtext = { kind: "longtext" } as const;
const date = { kind: "date" } as const;
const boolean = { kind: "boolean" } as const;
const number = { kind: "number" } as const;
const list = { kind: "list" } as const;
const ref = (target: RefTarget) => ({ kind: "ref", target }) as const;
const refs = (target: RefTarget) => ({ kind: "refs", target }) as const;
const field = (en: string, de: string, format: FieldFormat = text): CoreField => ({
  label: { en, de },
  format,
});

const ownership = {
  ownerId: field("Owner", "Verantwortlich", ref("user")),
  teamId: field("Team", "Team", ref("team")),
  tags: field("Tags", "Schlagwörter", list),
};

const address = {
  addressStreet: field("Street", "Straße"),
  addressPostalCode: field("Postal code", "Postleitzahl"),
  addressCity: field("City", "Ort"),
  addressRegion: field("Region", "Region"),
  addressCountry: field("Country", "Land"),
};

/**
 * The fields of each record type that the history shows. Keys not listed
 * here (ids, search text, versions, attribution, timestamps) are internal and
 * never shown.
 */
export const CORE_FIELDS: Record<RecordType, Record<string, CoreField>> = {
  contact: {
    salutation: field("Salutation", "Anrede"),
    firstName: field("First name", "Vorname"),
    lastName: field("Last name", "Nachname"),
    email: field("Email", "E-Mail"),
    additionalEmails: field("Other emails", "Weitere E-Mails", list),
    phone: field("Phone", "Telefon"),
    mobile: field("Mobile", "Mobil"),
    jobTitle: field("Job title", "Position"),
    ...address,
    website: field("Website", "Website"),
    linkedinUrl: field("LinkedIn", "LinkedIn"),
    avatarUrl: field("Photo", "Foto"),
    birthday: field("Birthday", "Geburtstag", date),
    notes: field("Notes", "Notizen", longtext),
    source: field("Source", "Quelle"),
    autoCreated: field("Created automatically", "Automatisch angelegt", boolean),
    emailStatus: field("Email status", "E-Mail-Status", {
      kind: "enum",
      options: {
        active: { en: "Active", de: "Aktiv" },
        unsubscribed: { en: "Unsubscribed", de: "Abgemeldet" },
        bounced: { en: "Bounced", de: "Unzustellbar" },
        complained: { en: "Marked as spam", de: "Als Spam markiert" },
      },
    }),
    organizationIds: field("Organizations", "Organisationen", refs("organization")),
    ...ownership,
  },
  organization: {
    name: field("Name", "Name"),
    legalName: field("Legal name", "Rechtlicher Name"),
    type: field("Type", "Art"),
    industry: field("Industry", "Branche"),
    size: field("Size", "Größe"),
    website: field("Website", "Website"),
    email: field("Email", "E-Mail"),
    phone: field("Phone", "Telefon"),
    ...address,
    logoUrl: field("Logo", "Logo"),
    description: field("Description", "Beschreibung", longtext),
    parentId: field("Parent organization", "Übergeordnete Organisation", ref("organization")),
    ...ownership,
  },
  deal: {
    title: field("Title", "Titel"),
    description: field("Description", "Beschreibung", longtext),
    amount: field("Amount", "Betrag", { kind: "currency" }),
    currency: field("Currency", "Währung"),
    probability: field("Probability (%)", "Wahrscheinlichkeit (%)", number),
    expectedCloseDate: field("Expected close date", "Erwarteter Abschluss", date),
    closedAt: field("Closed on", "Abgeschlossen am", date),
    pipelineId: field("Pipeline", "Pipeline", ref("pipeline")),
    stageId: field("Stage", "Phase", ref("stage")),
    organizationId: field("Organization", "Organisation", ref("organization")),
    contactIds: field("Contacts", "Kontakte", refs("contact")),
    ...ownership,
  },
};

/** `first_name` → `firstName`: services may log either. */
export function camelKey(key: string): string {
  return key.replace(/_([a-z])/g, (_match, char: string) => char.toUpperCase());
}

export const HISTORY_TEXT: Record<Locale, { removedField: (key: string) => string }> = {
  en: { removedField: (key) => `Removed field (${key})` },
  de: { removedField: (key) => `Entferntes Feld (${key})` },
};
