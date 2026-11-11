import { eq } from "drizzle-orm";
import { contactName } from "@crm/shared/format";
import { isLocale, type Locale } from "@crm/shared/locales";
import type { DbOrTx } from "../../db/client";
import { contacts, eventRegistrations } from "../../db/schema";
import { queueMessage } from "../../email/outbox";
import { renderSystemMail } from "../../email/system-mail";
import { loadBrand } from "../../public/brand";
import { formatLocation, formatWhen, STATUS_LABELS } from "./format";
import { icsAttachment } from "./ics";
import { confirmationUrl, manageUrl } from "./links";
import type { EventRow, RegistrationRow } from "./model";

/**
 * Emails to registrants, in the registration's language. They greet people
 * by the name on file, never by a name typed into the public form (which
 * nobody verified), and carry no tracking.
 */

export type RegistrantMailKind =
  "confirm-link" | "registered" | "waitlisted" | "promoted" | "existing" | "invitation-link" | "cancelled";

const TEXT = {
  en: {
    hello: "Hello {name},",
    helloAnonymous: "Hello,",
    when: "When: {when}",
    where: "Where: {where}",
    online: "Online: {url}",
    manage: "View or change your registration",
    confirmSubject: "Please confirm your registration: {title}",
    confirmHeading: "Confirm your registration",
    confirmIntro: "Thank you for registering for {title} ({when}).",
    confirmText:
      "Please confirm your registration with the button below. Until you do, we can't hold a place for you.",
    confirmAction: "Confirm registration",
    confirmFooter: "The link is valid for 7 days. If you didn't register, you can ignore this email.",
    registeredSubject: "You're registered: {title}",
    registeredHeading: "You're registered",
    registeredIntro: "Your place for {title} is confirmed.",
    registeredFooter:
      "The calendar file is attached. If you can't come, please cancel with the link above so someone else can take your place.",
    waitlistedSubject: "You're on the waitlist: {title}",
    waitlistedHeading: "You're on the waitlist",
    waitlistedIntro:
      "{title} is fully booked right now, so we have put you on the waitlist. If a place becomes free, we'll register you and let you know by email.",
    promotedSubject: "A place is free for you: {title}",
    promotedHeading: "You've got a place",
    promotedIntro: "A place became free, and you're now registered for {title}.",
    existingSubject: "Your registration for {title}",
    existingHeading: "Your registration",
    existingIntro:
      "We received a registration for {title} with your email address. You already have a registration for this event.",
    existingStatus: "Its status: {status}.",
    existingFooter: "If you didn't send this registration, you can ignore this email.",
    invitationSubject: "Your invitation: {title}",
    invitationHeading: "You're invited",
    invitationIntro: "You're invited to {title}. Use the button below to accept or decline the invitation.",
    invitationAction: "Answer the invitation",
    cancelledSubject: "Registration cancelled: {title}",
    cancelledHeading: "Your registration is cancelled",
    cancelledIntro: "We've cancelled your registration for {title}. Thank you for letting us know.",
  },
  de: {
    hello: "Hallo {name},",
    helloAnonymous: "Hallo,",
    when: "Wann: {when}",
    where: "Wo: {where}",
    online: "Online: {url}",
    manage: "Anmeldung ansehen oder ändern",
    confirmSubject: "Bitte bestätige deine Anmeldung: {title}",
    confirmHeading: "Bestätige deine Anmeldung",
    confirmIntro: "Danke für deine Anmeldung zu {title} ({when}).",
    confirmText:
      "Bitte bestätige deine Anmeldung mit dem Button unten. Erst dann können wir dir einen Platz freihalten.",
    confirmAction: "Anmeldung bestätigen",
    confirmFooter:
      "Der Link ist 7 Tage gültig. Wenn du dich nicht angemeldet hast, kannst du diese E-Mail ignorieren.",
    registeredSubject: "Du bist angemeldet: {title}",
    registeredHeading: "Du bist angemeldet",
    registeredIntro: "Dein Platz für {title} ist bestätigt.",
    registeredFooter:
      "Die Kalenderdatei ist angehängt. Wenn du nicht kommen kannst, storniere bitte über den Link oben, damit jemand anderes deinen Platz bekommt.",
    waitlistedSubject: "Du bist auf der Warteliste: {title}",
    waitlistedHeading: "Du bist auf der Warteliste",
    waitlistedIntro:
      "{title} ist im Moment ausgebucht, deshalb haben wir dich auf die Warteliste gesetzt. Wird ein Platz frei, melden wir dich an und sagen dir per E-Mail Bescheid.",
    promotedSubject: "Ein Platz ist frei geworden: {title}",
    promotedHeading: "Du hast einen Platz",
    promotedIntro: "Ein Platz ist frei geworden, und du bist jetzt für {title} angemeldet.",
    existingSubject: "Deine Anmeldung zu {title}",
    existingHeading: "Deine Anmeldung",
    existingIntro:
      "Wir haben eine Anmeldung zu {title} mit deiner E-Mail-Adresse erhalten. Du hast für diese Veranstaltung schon eine Anmeldung.",
    existingStatus: "Ihr Status: {status}.",
    existingFooter: "Wenn du diese Anmeldung nicht abgeschickt hast, kannst du diese E-Mail ignorieren.",
    invitationSubject: "Deine Einladung: {title}",
    invitationHeading: "Du bist eingeladen",
    invitationIntro: "Du bist zu {title} eingeladen. Über den Button unten kannst du zu- oder absagen.",
    invitationAction: "Auf die Einladung antworten",
    cancelledSubject: "Anmeldung storniert: {title}",
    cancelledHeading: "Deine Anmeldung ist storniert",
    cancelledIntro: "Wir haben deine Anmeldung zu {title} storniert. Danke, dass du Bescheid gegeben hast.",
  },
} satisfies Record<Locale, Record<string, string>>;

type Key = keyof (typeof TEXT)["en"];

function translator(locale: Locale) {
  return (key: Key, params: Record<string, string> = {}) =>
    TEXT[locale][key].replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match);
}

/**
 * Queues one registrant email in the caller's transaction. Returns false when
 * the contact has no address (nothing is sent).
 */
export async function sendRegistrantMail(
  db: DbOrTx,
  kind: RegistrantMailKind,
  event: EventRow,
  registration: Pick<RegistrationRow, "id" | "contactId" | "locale">,
  options: { to?: string } = {},
): Promise<boolean> {
  const [contact] = await db
    .select({ firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
    .from(contacts)
    .where(eq(contacts.id, registration.contactId));
  const to = options.to ?? contact?.email;
  if (!contact || !to) return false;
  const locale: Locale = isLocale(registration.locale) ? registration.locale : "en";
  const t = translator(locale);
  const brand = await loadBrand(db);
  const name = contactName(contact);
  const title = event.title;
  const when = formatWhen(event, locale);
  const where = formatLocation(event);
  const details = [
    t("when", { when }),
    ...(where ? [t("where", { where })] : []),
    ...(event.isOnline && event.onlineUrl ? [t("online", { url: event.onlineUrl })] : []),
  ];
  const greeting = name ? t("hello", { name }) : t("helloAnonymous");
  const manage = { label: t("manage"), url: manageUrl(registration.id, locale) };

  let mail: {
    subject: string;
    heading: string;
    paragraphs: string[];
    action?: typeof manage;
    footer?: string;
  };
  let attachIcs = false;
  switch (kind) {
    case "confirm-link":
      mail = {
        subject: t("confirmSubject", { title }),
        heading: t("confirmHeading"),
        paragraphs: [greeting, t("confirmIntro", { title, when }), t("confirmText")],
        action: { label: t("confirmAction"), url: confirmationUrl(registration.id, locale) },
        footer: t("confirmFooter"),
      };
      break;
    case "registered":
    case "promoted":
      mail = {
        subject: t(kind === "registered" ? "registeredSubject" : "promotedSubject", { title }),
        heading: t(kind === "registered" ? "registeredHeading" : "promotedHeading"),
        paragraphs: [
          greeting,
          t(kind === "registered" ? "registeredIntro" : "promotedIntro", { title }),
          ...details,
        ],
        action: manage,
        footer: t("registeredFooter"),
      };
      attachIcs = true;
      break;
    case "waitlisted":
      mail = {
        subject: t("waitlistedSubject", { title }),
        heading: t("waitlistedHeading"),
        paragraphs: [greeting, t("waitlistedIntro", { title }), t("when", { when })],
        action: manage,
      };
      break;
    case "existing": {
      const [current] = await db
        .select({ status: eventRegistrations.status })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, registration.id));
      mail = {
        subject: t("existingSubject", { title }),
        heading: t("existingHeading"),
        paragraphs: [
          greeting,
          t("existingIntro", { title }),
          ...(current ? [t("existingStatus", { status: STATUS_LABELS[locale][current.status] })] : []),
        ],
        action: manage,
        footer: t("existingFooter"),
      };
      break;
    }
    case "invitation-link":
      mail = {
        subject: t("invitationSubject", { title }),
        heading: t("invitationHeading"),
        paragraphs: [greeting, t("invitationIntro", { title }), t("when", { when })],
        action: { label: t("invitationAction"), url: manage.url },
        footer: t("existingFooter"),
      };
      break;
    case "cancelled":
      mail = {
        subject: t("cancelledSubject", { title }),
        heading: t("cancelledHeading"),
        paragraphs: [greeting, t("cancelledIntro", { title })],
      };
      break;
  }

  const rendered = renderSystemMail({
    heading: mail.heading,
    paragraphs: mail.paragraphs,
    action: mail.action,
    footer: mail.footer,
    brandColor: brand.brandColor,
    organizationName: brand.organizationName,
  });
  await queueMessage(db, {
    kind: `event.${kind}`,
    to: { email: to, name: name || null },
    subject: mail.subject.replace(/[\r\n]+/g, " "),
    html: rendered.html,
    text: rendered.text,
    teamId: event.teamId,
    contactId: registration.contactId,
    // Links in these messages act for the registrant: keep them out of the shared email log.
    logToTimeline: false,
    attachments: attachIcs ? [icsAttachment(event, brand.organizationName)] : [],
  });
  return true;
}
