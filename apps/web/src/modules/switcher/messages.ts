import { defineMessages } from "@/i18n";
export const messages = defineMessages({
  en: {
    title: "Switch apps",
    description:
      "Add Hub to the sidebar for this session. Each app still checks its own sign-in. This shares no records and grants no AI access.",
    connect: "Link Hub",
    disconnect: "Remove app links",
    available: "Hub is available in the sidebar.",
    sharing: "Hub can check access to this app for this session.",
    absent: "Access to Hub could not be confirmed. The sidebar link is hidden.",
    loading: "Checking this request…",
    failed: "This request is unavailable or has expired. Start again in Settings.",
    consent: "Show CRM in Hub?",
    account: "Signed in here as {name}.",
    details:
      "Allow {origin} to check whether this session can open CRM. It receives a yes or no answer only. This lasts up to eight hours and ends on sign-out. Remove app links in Settings to revoke both directions.",
    allow: "Allow access check",
    deny: "Decline",
    back: "Back to settings",
  },
  de: {
    title: "App wechseln",
    description:
      "Hub für diese Sitzung in der Seitenleiste anzeigen. Jede App prüft die Anmeldung selbst. Es werden keine Datensätze geteilt und keine KI-Rechte vergeben.",
    connect: "Hub verknüpfen",
    disconnect: "App-Verknüpfungen entfernen",
    available: "Hub ist in der Seitenleiste verfügbar.",
    sharing: "Hub darf für diese Sitzung den Zugriff auf diese App prüfen.",
    absent: "Der Zugriff auf Hub konnte nicht bestätigt werden. Der Link ist ausgeblendet.",
    loading: "Anfrage wird geprüft…",
    failed: "Die Anfrage ist nicht verfügbar oder abgelaufen. In den Einstellungen erneut beginnen.",
    consent: "CRM in Hub anzeigen?",
    account: "Hier angemeldet als {name}.",
    details:
      "Darf {origin} prüfen, ob diese Sitzung CRM öffnen kann? Die Antwort ist nur Ja oder Nein. Die Freigabe endet nach höchstens acht Stunden oder beim Abmelden. In den Einstellungen lassen sich beide Verknüpfungen entfernen.",
    allow: "Zugriffsprüfung erlauben",
    deny: "Ablehnen",
    back: "Zurück zu den Einstellungen",
  },
});
