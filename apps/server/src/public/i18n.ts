import type { Context } from "hono";
import { isLocale, type Locale } from "@crm/shared/locales";
import { config } from "../config";

/**
 * Translations of the public site (forms, unsubscribe) shared by
 * every module. Module-specific texts may live next to the module; common
 * words, field errors and notices belong here. German must have every English
 * key (checked by TypeScript). Placeholders: `{name}`.
 */
const en = {
  submit: "Submit",
  send: "Send",
  required: "Required",
  optional: "optional",
  requiredHint: "Fields marked with * are required.",
  selectPlaceholder: "Choose…",
  yes: "Yes",
  no: "No",
  language: "Language",
  privacyPolicy: "Privacy policy",
  privacyNotice: "We use your details only to handle this request.",
  privacyNoticeLink: "Read how we process personal data in our privacy policy.",
  honeypotLabel: "Leave this field empty",

  formErrors: "Please correct the highlighted fields.",
  errorRequired: "This field is required.",
  errorEmail: "Enter a valid email address.",
  errorPhone: "Enter a valid phone number.",
  errorNumber: "Enter a number, for example 1,234.56.",
  errorNumberUnclear: "Write {large} or {small}, so it is clear which number you mean.",
  errorNumberMin: "Enter a number of at least {min}.",
  errorNumberMax: "Enter a number of at most {max}.",
  errorDate: "Enter a valid date (YYYY-MM-DD).",
  errorOption: "Choose one of the options.",
  errorTooLong: "Use at most {max} characters.",
  errorConsent: "Please confirm to continue.",

  captchaSolving: "Running a quick security check…",
  captchaDone: "Security check complete.",
  captchaFailed: "The security check didn't work. Submit again or reload the page.",
  captchaNoscript:
    "This form uses an automatic security check that needs JavaScript. Please turn on JavaScript to send it.",
  captchaExpired: "The security check expired. Please submit the form again.",
  captchaInvalid: "The security check failed. Please submit the form again.",

  successTitle: "Thank you",
  successMessage: "We have received your submission.",
  errorTitle: "Something went wrong",
  errorMessage: "Please try again later.",
  tooManyRequestsTitle: "Too many requests",
  tooManyRequests: "You sent too many requests. Please wait a few minutes and try again.",
  rejectedTitle: "We couldn't accept this submission",
  rejected: "Please go back, check the form and try again.",
  tooLargeTitle: "The submission is too large",
  tooLarge: "Please shorten your answers and try again.",
  notFoundTitle: "Page not found",
  notFound: "This page doesn't exist or is no longer available.",
  linkInvalidTitle: "This link is no longer valid",
  linkInvalid: "The link has expired or was already used.",
  closedTitle: "Closed",
  closed: "This page no longer accepts submissions.",
} as const;

export type PublicMessageKey = keyof typeof en;

const de: Record<PublicMessageKey, string> = {
  submit: "Absenden",
  send: "Senden",
  required: "Pflichtfeld",
  optional: "optional",
  requiredHint: "Pflichtfelder sind mit * gekennzeichnet.",
  selectPlaceholder: "Auswählen…",
  yes: "Ja",
  no: "Nein",
  language: "Sprache",
  privacyPolicy: "Datenschutzerklärung",
  privacyNotice: "Wir verwenden deine Angaben nur, um diese Anfrage zu bearbeiten.",
  privacyNoticeLink: "Wie wir personenbezogene Daten verarbeiten, steht in unserer Datenschutzerklärung.",
  honeypotLabel: "Dieses Feld bitte leer lassen",

  formErrors: "Bitte korrigiere die markierten Felder.",
  errorRequired: "Dieses Feld ist ein Pflichtfeld.",
  errorEmail: "Gib eine gültige E-Mail-Adresse ein.",
  errorPhone: "Gib eine gültige Telefonnummer ein.",
  errorNumber: "Gib eine Zahl ein, zum Beispiel 1.234,56.",
  errorNumberUnclear: "Schreib {large} oder {small}, damit klar ist, welche Zahl du meinst.",
  errorNumberMin: "Gib eine Zahl von mindestens {min} ein.",
  errorNumberMax: "Gib eine Zahl von höchstens {max} ein.",
  errorDate: "Gib ein gültiges Datum ein (JJJJ-MM-TT).",
  errorOption: "Wähle eine der Optionen.",
  errorTooLong: "Verwende höchstens {max} Zeichen.",
  errorConsent: "Bitte bestätige, um fortzufahren.",

  captchaSolving: "Kurze Sicherheitsprüfung läuft…",
  captchaDone: "Sicherheitsprüfung abgeschlossen.",
  captchaFailed:
    "Die Sicherheitsprüfung hat nicht funktioniert. Sende das Formular erneut oder lade die Seite neu.",
  captchaNoscript:
    "Dieses Formular nutzt eine automatische Sicherheitsprüfung, die JavaScript braucht. Bitte aktiviere JavaScript, um es zu senden.",
  captchaExpired: "Die Sicherheitsprüfung ist abgelaufen. Bitte sende das Formular erneut.",
  captchaInvalid: "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte sende das Formular erneut.",

  successTitle: "Vielen Dank",
  successMessage: "Wir haben deine Angaben erhalten.",
  errorTitle: "Etwas ist schiefgelaufen",
  errorMessage: "Bitte versuche es später noch einmal.",
  tooManyRequestsTitle: "Zu viele Anfragen",
  tooManyRequests:
    "Du hast zu viele Anfragen gesendet. Bitte warte ein paar Minuten und versuche es dann erneut.",
  rejectedTitle: "Wir konnten diese Angaben nicht annehmen",
  rejected: "Bitte geh zurück, prüfe das Formular und versuche es erneut.",
  tooLargeTitle: "Die Angaben sind zu umfangreich",
  tooLarge: "Bitte kürze deine Antworten und versuche es erneut.",
  notFoundTitle: "Seite nicht gefunden",
  notFound: "Diese Seite gibt es nicht oder sie ist nicht mehr verfügbar.",
  linkInvalidTitle: "Dieser Link ist nicht mehr gültig",
  linkInvalid: "Der Link ist abgelaufen oder wurde bereits verwendet.",
  closedTitle: "Geschlossen",
  closed: "Auf dieser Seite sind keine Einsendungen mehr möglich.",
};

export const PUBLIC_MESSAGES: Record<Locale, Record<PublicMessageKey, string>> = { en, de };

export type PublicT = (key: PublicMessageKey, params?: Record<string, string | number>) => string;

/** The translate function of the public catalog for a locale. */
export function publicT(locale: Locale): PublicT {
  const catalog = PUBLIC_MESSAGES[locale] ?? PUBLIC_MESSAGES.en;
  return (key, params) => {
    const template = catalog[key] ?? en[key];
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      Object.hasOwn(params, name) ? String(params[name]) : match,
    );
  };
}

/** Names of the languages in their own language, for a language switch. */
export const LANGUAGE_NAMES: Record<Locale, string> = { en: "English", de: "Deutsch" };

/** The supported locale an Accept-Language header prefers most (q-values respected), or null. */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(",")
    .slice(0, 20)
    .map((part, index) => {
      const [range = "", ...params] = part.trim().split(";");
      const q = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
      const quality = q ? Number(q.slice(2)) : 1;
      return { tag: range.trim().toLowerCase().split("-")[0] ?? "", quality, index };
    })
    .filter((entry) => Number.isFinite(entry.quality) && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const entry of ranked) if (isLocale(entry.tag)) return entry.tag;
  return null;
}

/** Locale negotiation without a request: `?lang=`, then Accept-Language, then the fallback. */
export function resolvePublicLocale(input: {
  query?: string | null;
  acceptLanguage?: string | null;
  fallback: Locale;
}): Locale {
  const requested = input.query?.trim().toLowerCase();
  if (isLocale(requested)) return requested;
  return localeFromAcceptLanguage(input.acceptLanguage) ?? input.fallback;
}

/**
 * The language of a public page: `?lang=en|de`, then the browser's
 * Accept-Language, then `fallback` (e.g. the form's language;
 * default DEFAULT_LOCALE).
 */
export function negotiateLocale(c: Context, fallback?: Locale | string | null): Locale {
  return resolvePublicLocale({
    query: c.req.query("lang"),
    acceptLanguage: c.req.header("accept-language"),
    fallback: isLocale(fallback) ? fallback : config().DEFAULT_LOCALE,
  });
}

/** `path` with `?lang=` set, so a form posts back (and a link opens) in the same language. */
export function localizedPath(path: string, locale: Locale): string {
  const [base = "", hash] = path.split("#", 2);
  const [pathname = "", search = ""] = base.split("?", 2);
  const params = new URLSearchParams(search);
  params.set("lang", locale);
  return `${pathname}?${params.toString()}${hash !== undefined ? `#${hash}` : ""}`;
}
