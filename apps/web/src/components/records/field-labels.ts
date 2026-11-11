import type { RecordType } from "@crm/shared/entities";
import type { Locale } from "@crm/shared/locales";
import type { FieldCatalog } from "@crm/shared/api/records";
import type { ImportFields } from "@crm/shared/api/imports";

/**
 * Translations of the built-in fields of each record type. The server's field
 * catalog (`GET /metadata/{type}/fields`) names them in English, as the API
 * does for everyone; the web app shows them in the person's language. Custom
 * fields keep the labels administrators gave them.
 */
type FieldText = { label: string; description?: string; options?: Record<string, string> };
type Translations = Partial<Record<string, FieldText>>;

const attribution: Translations = {
  createdAt: { label: "Erstellt" },
  updatedAt: { label: "Zuletzt geändert" },
  createdBy: { label: "Erstellt von" },
  updatedBy: { label: "Zuletzt geändert von" },
};

const ownership: Translations = {
  ownerId: { label: "Verantwortlich" },
  teamId: { label: "Team" },
  tags: { label: "Schlagwörter" },
};

const address: Translations = {
  addressStreet: { label: "Straße" },
  addressPostalCode: { label: "Postleitzahl" },
  addressCity: { label: "Ort" },
  addressRegion: { label: "Region" },
  addressCountry: { label: "Land" },
};

const GERMAN: Record<RecordType, Translations> = {
  contact: {
    name: { label: "Name" },
    firstName: { label: "Vorname" },
    lastName: { label: "Nachname" },
    salutation: { label: "Anrede" },
    email: { label: "E-Mail" },
    additionalEmails: { label: "Weitere E-Mail-Adressen" },
    phone: { label: "Telefon" },
    mobile: { label: "Mobil" },
    jobTitle: { label: "Position" },
    organizationId: {
      label: "Organisation",
      description: "Die Hauptorganisation; Filter finden jede verknüpfte Organisation.",
    },
    ...address,
    website: { label: "Website" },
    linkedinUrl: { label: "LinkedIn" },
    birthday: { label: "Geburtstag" },
    notes: { label: "Notizen" },
    source: { label: "Quelle" },
    emailStatus: {
      label: "E-Mail-Status",
      options: {
        active: "Aktiv",
        unsubscribed: "Abgemeldet",
        bounced: "Unzustellbar",
        complained: "Als Spam markiert",
      },
    },
    autoCreated: { label: "Automatisch angelegt" },
    ...ownership,
    ...attribution,
  },
  organization: {
    name: { label: "Name" },
    legalName: { label: "Rechtlicher Name" },
    type: { label: "Art" },
    industry: { label: "Branche" },
    size: { label: "Größe" },
    website: { label: "Website" },
    email: { label: "E-Mail" },
    phone: { label: "Telefon" },
    parentId: {
      label: "Übergeordnete Organisation",
      description: "Die Organisation, zu der diese gehört. Eine gelöschte zählt als keine.",
    },
    ...address,
    logoUrl: { label: "Logo-URL" },
    description: { label: "Beschreibung" },
    ...ownership,
    ...attribution,
  },
  deal: {
    title: { label: "Titel" },
    pipelineId: {
      label: "Pipeline",
      description:
        "Wer einen Deal in eine andere Pipeline verschiebt, braucht auch eine Phase dieser Pipeline.",
    },
    stageId: { label: "Phase" },
    amount: { label: "Betrag" },
    currency: { label: "Währung" },
    probability: { label: "Wahrscheinlichkeit (%)" },
    weightedAmount: { label: "Gewichteter Betrag", description: "Betrag × Wahrscheinlichkeit" },
    expectedCloseDate: { label: "Erwarteter Abschluss" },
    closedAt: {
      label: "Abgeschlossen am",
      description: "Wird gesetzt, wenn der Deal in eine gewonnene oder verlorene Phase kommt.",
    },
    stageChangedAt: { label: "In der Phase seit" },
    organizationId: { label: "Organisation" },
    contactIds: {
      label: "Kontakte",
      description: "Filter finden jeden verknüpften Kontakt; die Liste zeigt den ersten.",
    },
    description: { label: "Beschreibung" },
    ...ownership,
    ...attribution,
  },
  meeting: {
    title: { label: "Titel" },
    status: {
      label: "Status",
      options: { planned: "Geplant", completed: "Stattgefunden", cancelled: "Abgesagt" },
    },
    startAt: { label: "Beginn" },
    endAt: { label: "Ende" },
    location: { label: "Ort" },
    meetingUrl: { label: "Link zum Termin" },
    participants: {
      label: "Teilnehmende",
      description: "Kontakte, die teilnehmen; Filter finden alle Teilnehmenden.",
    },
    organizations: {
      label: "Organisationen",
      description: "Verknüpfte Organisationen; Filter finden jede verknüpfte Organisation.",
    },
    dealId: { label: "Deal" },
    description: { label: "Beschreibung" },
    notes: { label: "Notizen" },
    ...ownership,
    ...attribution,
  },
  event: {
    title: { label: "Titel" },
    status: {
      label: "Status",
      options: {
        draft: "Entwurf",
        published: "Veröffentlicht",
        cancelled: "Abgesagt",
        completed: "Abgeschlossen",
      },
    },
    startAt: { label: "Beginn", description: "Auf den Seiten der Veranstaltung in ihrer Zeitzone." },
    endAt: { label: "Ende" },
    timeZone: { label: "Zeitzone" },
    locale: { label: "Sprache", options: { en: "Englisch", de: "Deutsch" } },
    eventType: { label: "Art" },
    slug: { label: "Seitenadresse" },
    summary: { label: "Kurzbeschreibung" },
    description: { label: "Beschreibung" },
    locationName: { label: "Ort" },
    locationAddress: { label: "Adresse" },
    isOnline: { label: "Online" },
    onlineUrl: { label: "Online-Link" },
    capacity: { label: "Plätze" },
    placesTaken: {
      label: "Belegte Plätze",
      description: "Angemeldete, eingecheckte und nicht erschienene Anmeldungen.",
    },
    placesLeft: { label: "Freie Plätze", description: "Leer ohne Platzbegrenzung." },
    registrationCount: {
      label: "Anmeldungen",
      description: "Angemeldete, wartende, eingecheckte und nicht erschienene Anmeldungen.",
    },
    waitlistCount: { label: "Auf der Warteliste" },
    attendedCount: { label: "Eingecheckt" },
    registrationOpen: { label: "Anmeldung offen" },
    registrationDeadline: { label: "Anmeldeschluss" },
    waitlistEnabled: { label: "Warteliste aktiv" },
    requireConfirmation: { label: "Per E-Mail bestätigen" },
    isListed: { label: "Öffentlich gelistet" },
    coverImageUrl: { label: "Titelbild" },
    ...ownership,
    ...attribution,
  },
};

/** The text of a built-in field in a language, or undefined to keep the server's (English) text. */
export function coreFieldText(type: RecordType, key: string, locale: Locale): FieldText | undefined {
  return locale === "de" ? GERMAN[type]?.[key] : undefined;
}

type Localizable = {
  label: string;
  description?: string | null;
  options?: { value: string; label: string }[];
};

/** A field with its built-in label, description and option labels in the person's language. */
export function localizeField<F extends Localizable>(
  type: RecordType,
  key: string,
  source: "core" | "custom",
  field: F,
  locale: Locale,
): F {
  const text = source === "core" ? coreFieldText(type, key, locale) : undefined;
  if (!text) return field;
  return {
    ...field,
    label: text.label,
    ...(text.description && field.description ? { description: text.description } : {}),
    ...(text.options && field.options
      ? {
          options: field.options.map((option) => ({
            ...option,
            label: text.options?.[option.value] ?? option.label,
          })),
        }
      : {}),
  };
}

/** The field catalog with built-in fields in the person's language. */
export function localizeCatalog(catalog: FieldCatalog, locale: Locale): FieldCatalog {
  if (locale === "en") return catalog;
  const type = catalog.entityType as RecordType;
  return {
    ...catalog,
    fields: catalog.fields.map((field) => localizeField(type, field.key, field.source, field, locale)),
  };
}

/** The import fields (`GET /imports/{type}/fields`) with built-in fields in the person's language. */
export function localizeImportFields(fields: ImportFields, locale: Locale): ImportFields {
  if (locale === "en") return fields;
  return {
    ...fields,
    fields: fields.fields.map((field) => localizeField(fields.type, field.id, field.source, field, locale)),
  };
}
