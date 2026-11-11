import type { Locale } from "@crm/shared/locales";

/**
 * Texts of the public event pages (the shared words, field errors and notices
 * come from src/public/i18n.ts). Placeholders: `{name}`.
 */
const en = {
  eventsTitle: "Events",
  eventsIntro: "Upcoming events of {org}.",
  noEvents: "There are no upcoming events right now.",
  when: "When",
  where: "Where",
  online: "Online",
  onlineNote: "Online event: you receive the link after registering.",
  addToCalendar: "Add to calendar",
  programme: "Programme",
  speakers: "With {names}",
  placesLeft: "{count} places left",
  placeLeft: "1 place left",
  waitlistOnly: "Fully booked: register to join the waitlist.",
  cancelledBadge: "Cancelled",
  registerTitle: "Register",
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  consent: "I agree that my details are stored and used to handle my registration.",
  registerButton: "Register",
  registerPrivacy: "We use your details only to handle your registration for this event.",
  confirmHint: "After registering, you'll get an email with a link to confirm your registration.",
  stateClosed: "Registration for this event is closed.",
  stateDeadline: "The registration deadline has passed.",
  stateFull: "This event is fully booked.",
  stateCancelled: "This event has been cancelled.",
  statePast: "This event has already taken place.",
  stateDraft: "Registration is not open yet.",
  unavailableTitle: "Registration is not possible",
  thanksTitle: "Thank you",
  thanksConfirm:
    "Please check your inbox: we've sent an email to the address you entered. Open the link in it to confirm your registration.",
  thanksDirect: "We've sent an email with the details of your registration to the address you entered.",
  backToEvent: "Back to the event",
  confirmTitle: "Confirm your registration",
  confirmIntro: "Please confirm your registration for {title}.",
  confirmButton: "Confirm registration",
  confirmedTitle: "You're registered",
  confirmedText:
    "Your registration for {title} is confirmed. We've sent you an email with the details and a calendar file.",
  waitlistedTitle: "You're on the waitlist",
  waitlistedText:
    "{title} is fully booked, so we've put you on the waitlist. If a place becomes free, we'll register you and let you know by email.",
  fullTitle: "Fully booked",
  fullText: "{title} is fully booked, and there is no waitlist. Your registration was not confirmed.",
  closedTitle: "Registration is closed",
  closedText: "This event no longer accepts registrations.",
  manageTitle: "Your registration",
  status: "Status",
  answers: "Your answers",
  saveAnswers: "Save answers",
  savedTitle: "Saved",
  savedText: "Your answers are saved. Your registration is unchanged.",
  cancelTitle: "Can't come?",
  cancelText: "Cancel your registration so someone else can take your place.",
  cancelConfirm: "Yes, cancel my registration.",
  cancelButton: "Cancel registration",
  cancelledTitle: "Registration cancelled",
  cancelledText: "Your registration for {title} is cancelled. Thank you for letting us know.",
  lockedText:
    "This registration can't be changed here anymore. If something is wrong, please contact the organizers.",
  pendingText: "This registration is not confirmed yet. Open the confirmation link in the email we sent you.",
  invitedTitle: "You're invited",
  invitedText: "You're invited to {title}. Will you come?",
  accept: "Yes, I'll come",
  decline: "No, I can't come",
  maybe: "Maybe",
  acceptedText: "Thank you! Your place is confirmed. We've sent you an email with the details.",
  declinedTitle: "Thanks for letting us know",
  declinedText: "We've noted that you can't come to {title}.",
  maybeTitle: "Answer saved",
  maybeText: "We've noted your answer. You can come back to this page later to accept or decline.",
  eventOver: "This event is over or cancelled, so the registration can't be changed anymore.",
} as const;

export type EventPageKey = keyof typeof en;

const de: Record<EventPageKey, string> = {
  eventsTitle: "Veranstaltungen",
  eventsIntro: "Kommende Veranstaltungen von {org}.",
  noEvents: "Im Moment sind keine Veranstaltungen geplant.",
  when: "Wann",
  where: "Wo",
  online: "Online",
  onlineNote: "Online-Veranstaltung: Den Link bekommst du nach der Anmeldung.",
  addToCalendar: "Zum Kalender hinzufügen",
  programme: "Programm",
  speakers: "Mit {names}",
  placesLeft: "Noch {count} Plätze frei",
  placeLeft: "Noch 1 Platz frei",
  waitlistOnly: "Ausgebucht: Melde dich an, um auf die Warteliste zu kommen.",
  cancelledBadge: "Abgesagt",
  registerTitle: "Anmelden",
  firstName: "Vorname",
  lastName: "Nachname",
  email: "E-Mail",
  consent: "Ich bin einverstanden, dass meine Angaben gespeichert und für meine Anmeldung verwendet werden.",
  registerButton: "Anmelden",
  registerPrivacy: "Wir verwenden deine Angaben nur für deine Anmeldung zu dieser Veranstaltung.",
  confirmHint: "Nach der Anmeldung bekommst du eine E-Mail mit einem Link, um deine Anmeldung zu bestätigen.",
  stateClosed: "Die Anmeldung für diese Veranstaltung ist geschlossen.",
  stateDeadline: "Die Anmeldefrist ist abgelaufen.",
  stateFull: "Diese Veranstaltung ist ausgebucht.",
  stateCancelled: "Diese Veranstaltung wurde abgesagt.",
  statePast: "Diese Veranstaltung hat bereits stattgefunden.",
  stateDraft: "Die Anmeldung ist noch nicht geöffnet.",
  unavailableTitle: "Anmeldung nicht möglich",
  thanksTitle: "Vielen Dank",
  thanksConfirm:
    "Bitte schau in dein Postfach: Wir haben eine E-Mail an die angegebene Adresse geschickt. Öffne den Link darin, um deine Anmeldung zu bestätigen.",
  thanksDirect: "Wir haben eine E-Mail mit den Details deiner Anmeldung an die angegebene Adresse geschickt.",
  backToEvent: "Zurück zur Veranstaltung",
  confirmTitle: "Bestätige deine Anmeldung",
  confirmIntro: "Bitte bestätige deine Anmeldung zu {title}.",
  confirmButton: "Anmeldung bestätigen",
  confirmedTitle: "Du bist angemeldet",
  confirmedText:
    "Deine Anmeldung zu {title} ist bestätigt. Wir haben dir eine E-Mail mit den Details und einer Kalenderdatei geschickt.",
  waitlistedTitle: "Du bist auf der Warteliste",
  waitlistedText:
    "{title} ist ausgebucht, deshalb haben wir dich auf die Warteliste gesetzt. Wird ein Platz frei, melden wir dich an und sagen dir per E-Mail Bescheid.",
  fullTitle: "Ausgebucht",
  fullText: "{title} ist ausgebucht, und es gibt keine Warteliste. Deine Anmeldung wurde nicht bestätigt.",
  closedTitle: "Anmeldung geschlossen",
  closedText: "Für diese Veranstaltung sind keine Anmeldungen mehr möglich.",
  manageTitle: "Deine Anmeldung",
  status: "Status",
  answers: "Deine Antworten",
  saveAnswers: "Antworten speichern",
  savedTitle: "Gespeichert",
  savedText: "Deine Antworten sind gespeichert. Deine Anmeldung bleibt unverändert.",
  cancelTitle: "Du kannst nicht kommen?",
  cancelText: "Storniere deine Anmeldung, damit jemand anderes deinen Platz bekommt.",
  cancelConfirm: "Ja, ich möchte meine Anmeldung stornieren.",
  cancelButton: "Anmeldung stornieren",
  cancelledTitle: "Anmeldung storniert",
  cancelledText: "Deine Anmeldung zu {title} ist storniert. Danke, dass du Bescheid gegeben hast.",
  lockedText:
    "Diese Anmeldung kann hier nicht mehr geändert werden. Wenn etwas nicht stimmt, wende dich bitte an das Organisationsteam.",
  pendingText:
    "Diese Anmeldung ist noch nicht bestätigt. Öffne den Bestätigungslink in der E-Mail, die wir dir geschickt haben.",
  invitedTitle: "Du bist eingeladen",
  invitedText: "Du bist zu {title} eingeladen. Kommst du?",
  accept: "Ja, ich komme",
  decline: "Nein, ich kann nicht",
  maybe: "Vielleicht",
  acceptedText: "Danke! Dein Platz ist bestätigt. Wir haben dir eine E-Mail mit den Details geschickt.",
  declinedTitle: "Danke für deine Rückmeldung",
  declinedText: "Wir haben notiert, dass du nicht zu {title} kommen kannst.",
  maybeTitle: "Antwort gespeichert",
  maybeText:
    "Wir haben deine Antwort notiert. Du kannst später auf diese Seite zurückkommen und zu- oder absagen.",
  eventOver:
    "Diese Veranstaltung ist vorbei oder abgesagt, deshalb kann die Anmeldung nicht mehr geändert werden.",
};

const CATALOG: Record<Locale, Record<EventPageKey, string>> = { en, de };

export type EventT = (key: EventPageKey, params?: Record<string, string | number>) => string;

export function eventT(locale: Locale): EventT {
  const catalog = CATALOG[locale] ?? en;
  return (key, params) => {
    const template = catalog[key] ?? en[key];
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      Object.hasOwn(params, name) ? String(params[name]) : match,
    );
  };
}
