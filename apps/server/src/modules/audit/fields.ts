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
const datetime = { kind: "datetime" } as const;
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
  event: {
    title: field("Title", "Titel"),
    slug: field("Page address", "Seitenadresse"),
    summary: field("Summary", "Kurzbeschreibung", longtext),
    description: field("Description", "Beschreibung", longtext),
    eventType: field("Type", "Art"),
    status: field("Status", "Status", {
      kind: "enum",
      options: {
        draft: { en: "Draft", de: "Entwurf" },
        published: { en: "Published", de: "Veröffentlicht" },
        cancelled: { en: "Cancelled", de: "Abgesagt" },
        completed: { en: "Completed", de: "Abgeschlossen" },
      },
    }),
    startAt: field("Starts", "Beginn", datetime),
    endAt: field("Ends", "Ende", datetime),
    timeZone: field("Time zone", "Zeitzone"),
    locale: field("Language", "Sprache"),
    locationName: field("Venue", "Ort"),
    locationAddress: field("Address", "Adresse"),
    isOnline: field("Online", "Online", boolean),
    onlineUrl: field("Online link", "Online-Link"),
    capacity: field("Capacity", "Plätze", number),
    registrationOpen: field("Registration open", "Anmeldung offen", boolean),
    registrationDeadline: field("Registration deadline", "Anmeldeschluss", datetime),
    waitlistEnabled: field("Waiting list", "Warteliste", boolean),
    requireConfirmation: field(
      "Confirm registrations by email",
      "Anmeldungen per E-Mail bestätigen",
      boolean,
    ),
    isListed: field("Listed publicly", "Öffentlich gelistet", boolean),
    coverImageUrl: field("Cover image", "Titelbild"),
    ...ownership,
  },
  meeting: {
    title: field("Title", "Titel"),
    description: field("Description", "Beschreibung", longtext),
    status: field("Status", "Status", {
      kind: "enum",
      options: {
        planned: { en: "Planned", de: "Geplant" },
        completed: { en: "Completed", de: "Stattgefunden" },
        cancelled: { en: "Cancelled", de: "Abgesagt" },
      },
    }),
    startAt: field("Starts", "Beginn", datetime),
    endAt: field("Ends", "Ende", datetime),
    location: field("Location", "Ort"),
    meetingUrl: field("Meeting link", "Link zum Termin"),
    notes: field("Notes", "Notizen", longtext),
    dealId: field("Deal", "Deal", ref("deal")),
    contactIds: field("Participants", "Teilnehmende", refs("contact")),
    participantIds: field("Participants", "Teilnehmende", refs("contact")),
    organizationIds: field("Organizations", "Organisationen", refs("organization")),
    ownerId: ownership.ownerId,
    teamId: ownership.teamId,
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
