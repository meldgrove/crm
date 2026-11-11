import { defineMessages } from "@/i18n";

export const messages = defineMessages({
  en: {
    title: "API keys",
    description:
      "Keys let integrations and AI agents use the REST API and the MCP server. Each key has a role and scopes.",
    create: "Create API key",
    developerDocs: "API documentation",
    emptyTitle: "No API keys yet",
    emptyText: "Create a key for each integration, with only the scopes it needs.",
    name: "Name",
    descriptionLabel: "Description",
    descriptionHint: "What uses this key, and who to ask about it.",
    role: "Role",
    scopes: "Scopes",
    scopeCount: "{count} scopes",
    scopeCount_one: "1 scope",
    lastUsed: "Last used",
    never: "Never",
    expires: "Expires",
    noExpiry: "Never",
    status: "Status",
    createdBy: "Created by",
    creatorDeactivated: "Deactivated",
    creatorDeactivatedHint:
      "The person who created this key is deactivated. The key still works; review whether it is still needed.",
    unknownCreator: "Unknown",
    statusActive: "Active",
    statusExpired: "Expired",
    statusRevoked: "Revoked",
    roleViewer: "Viewer",
    roleMember: "Member",
    roleManager: "Manager",
    roleViewerHint: "Reads records it may see. Cannot change anything.",
    roleMemberHint: "Reads and writes records it may see, like a team member without a team.",
    roleManagerHint: "Like a member, and may manage records it can access.",
    scopesHint: "The key can only call endpoints whose scope it has.",
    scopesViewerHint: "Viewer keys can only have read scopes.",
    selectAllRead: "All read scopes",
    selectAllWrite: "All read and write scopes",
    clearScopes: "Clear",
    read: "Read",
    write: "Write",
    resource: "Data",
    expiry: "Expiry",
    expiry30: "In 30 days",
    expiry90: "In 90 days",
    expiry365: "In one year",
    expiryCustom: "On a date",
    expiryNever: "Never expires",
    expiryNeverHint: "A key without expiry works until you revoke it. Prefer an expiry date.",
    expiryDate: "Expiry date",
    creating: "Creating…",
    createdTitle: "Copy your new API key",
    createdWarning: "This is the only time the key is shown. Store it in a password manager or secret store.",
    token: "API key",
    done: "Done",
    edit: "Edit",
    editTitle: "Edit API key",
    revoke: "Revoke",
    revokeTitle: "Revoke “{name}”?",
    revokeText: "Integrations using this key stop working at once. This cannot be undone.",
    revoked: "API key revoked",
    created: "API key created",
    saved: "API key saved",
    actionsFor: "Actions for {name}",
    resource_contacts: "Contacts",
    resource_organizations: "Organizations",
    resource_deals: "Deals",
    resource_meetings: "Meetings",
    resource_events: "Events",
    resource_forms: "Forms",
    resource_segments: "Segments",
    resource_mailings: "Mailings",
    resource_activities: "Activities",
    resource_metadata: "Fields and settings",
  },
  de: {
    title: "API-Schlüssel",
    description:
      "Mit Schlüsseln nutzen Integrationen und KI-Agenten die REST-API und den MCP-Server. Jeder Schlüssel hat eine Rolle und Berechtigungen.",
    create: "API-Schlüssel erstellen",
    developerDocs: "API-Dokumentation",
    emptyTitle: "Noch keine API-Schlüssel",
    emptyText: "Erstelle für jede Integration einen eigenen Schlüssel mit nur den nötigen Berechtigungen.",
    name: "Name",
    descriptionLabel: "Beschreibung",
    descriptionHint: "Was diesen Schlüssel nutzt und wer dafür zuständig ist.",
    role: "Rolle",
    scopes: "Berechtigungen",
    scopeCount: "{count} Berechtigungen",
    scopeCount_one: "1 Berechtigung",
    lastUsed: "Zuletzt verwendet",
    never: "Nie",
    expires: "Läuft ab",
    noExpiry: "Nie",
    status: "Status",
    createdBy: "Erstellt von",
    creatorDeactivated: "Deaktiviert",
    creatorDeactivatedHint:
      "Die Person, die diesen Schlüssel erstellt hat, ist deaktiviert. Der Schlüssel funktioniert weiter; prüfe, ob er noch gebraucht wird.",
    unknownCreator: "Unbekannt",
    statusActive: "Aktiv",
    statusExpired: "Abgelaufen",
    statusRevoked: "Widerrufen",
    roleViewer: "Betrachter",
    roleMember: "Mitglied",
    roleManager: "Manager",
    roleViewerHint: "Liest Datensätze, die er sehen darf. Kann nichts ändern.",
    roleMemberHint: "Liest und ändert Datensätze, die er sehen darf, wie ein Mitglied ohne Team.",
    roleManagerHint: "Wie ein Mitglied und darf zugängliche Datensätze verwalten.",
    scopesHint: "Der Schlüssel kann nur Endpunkte aufrufen, für die er die Berechtigung hat.",
    scopesViewerHint: "Betrachter-Schlüssel können nur Leseberechtigungen haben.",
    selectAllRead: "Alle Leseberechtigungen",
    selectAllWrite: "Alle Lese- und Schreibberechtigungen",
    clearScopes: "Leeren",
    read: "Lesen",
    write: "Schreiben",
    resource: "Daten",
    expiry: "Ablauf",
    expiry30: "In 30 Tagen",
    expiry90: "In 90 Tagen",
    expiry365: "In einem Jahr",
    expiryCustom: "An einem Datum",
    expiryNever: "Läuft nie ab",
    expiryNeverHint:
      "Ein Schlüssel ohne Ablauf funktioniert, bis du ihn widerrufst. Besser ein Ablaufdatum wählen.",
    expiryDate: "Ablaufdatum",
    creating: "Wird erstellt…",
    createdTitle: "Kopiere deinen neuen API-Schlüssel",
    createdWarning:
      "Der Schlüssel wird nur dieses eine Mal angezeigt. Bewahre ihn in einem Passwortmanager oder Secret Store auf.",
    token: "API-Schlüssel",
    done: "Fertig",
    edit: "Bearbeiten",
    editTitle: "API-Schlüssel bearbeiten",
    revoke: "Widerrufen",
    revokeTitle: "„{name}“ widerrufen?",
    revokeText:
      "Integrationen mit diesem Schlüssel funktionieren sofort nicht mehr. Das lässt sich nicht rückgängig machen.",
    revoked: "API-Schlüssel widerrufen",
    created: "API-Schlüssel erstellt",
    saved: "API-Schlüssel gespeichert",
    actionsFor: "Aktionen für {name}",
    resource_contacts: "Kontakte",
    resource_organizations: "Organisationen",
    resource_deals: "Deals",
    resource_meetings: "Termine",
    resource_events: "Veranstaltungen",
    resource_forms: "Formulare",
    resource_segments: "Segmente",
    resource_mailings: "Mailings",
    resource_activities: "Aktivitäten",
    resource_metadata: "Felder und Einstellungen",
  },
});

export type MessageKey = keyof typeof messages.en;

/** The message key of a scope resource (`contacts` → `resource_contacts`). */
export function resourceKey(resource: string): MessageKey {
  const key = `resource_${resource}`;
  return (key in messages.en ? key : "resource") as MessageKey;
}

export const secretMessages = defineMessages({
  en: { copy: "Copy", copied: "Copied", copyFailed: "Could not copy. Select the text and copy it." },
  de: {
    copy: "Kopieren",
    copied: "Kopiert",
    copyFailed: "Kopieren nicht möglich. Markiere den Text und kopiere ihn.",
  },
});

/** The developer page (/admin/api). Code samples are not translated. */
export const developerMessages = defineMessages({
  en: {
    title: "API",
    description: "Connect integrations, scripts and AI agents to the CRM.",
    manageKeys: "Manage API keys",
    manageWebhooks: "Manage webhooks",
    baseTitle: "Base URL and OpenAPI",
    baseText:
      "Every endpoint lives under the base URL below. The OpenAPI document describes all endpoints, parameters and response shapes; use it to generate a client or to explore the API.",
    baseUrl: "Base URL",
    openapi: "Open the OpenAPI document",
    mcpText: "AI agents can also use the MCP server at {url} with the same API keys.",
    authTitle: "Authentication",
    authText:
      "Create an API key for each integration and send it as a bearer token. A key acts as its own user: it sees only records it may access (shared with it, or with everyone), never the records of the person who created it.",
    authErrors:
      "A missing, unknown, expired or revoked key answers 401. A key without the endpoint's scope, or with a role that may not do the action, answers 403. API keys cannot use account or administration endpoints.",
    scopesTitle: "Scopes and roles",
    scopesText:
      "A request needs both: the scope of the endpoint, and a role that allows the action. Viewer keys can only read; member and manager keys can write where they have access.",
    scopeRead: "Read scope",
    scopeWrite: "Write scope",
    requestsTitle: "Requests, errors and pagination",
    requestsText:
      "Requests and responses are JSON. Dates are ISO 8601 strings in UTC. Edits send the record's `version`; if someone else changed it meanwhile, the answer is 409.",
    errorsText:
      "Errors have one shape: a stable `code`, a `message` for people and, for invalid input (422), `fields` with messages per field.",
    paginationText:
      "Lists take `page` (from 1) and `pageSize` (up to 200), plus `q` (search), `sort`, `direction` and `filter`, and answer with `items`, `total`, `page` and `pageSize`.",
    idempotencyTitle: "Safe retries (Idempotency-Key)",
    idempotencyText:
      "Send an `Idempotency-Key` header (up to 200 characters, e.g. a UUID) with POST, PATCH, PUT and DELETE requests. If the response gets lost, send the same request with the same key again: you get the first response back with `Idempotent-Replayed: true` instead of a second change.",
    idempotencyRules:
      "Keys belong to the API key and are kept for 24 hours. The same key with a different request answers 409, as does a repeat while the first request is still running (wait for `Retry-After`). Invalid input (400, 422), rate limits (429) and server errors (5xx) are not stored, so you can retry with the same key.",
    limitsTitle: "Rate limits",
    limitsText:
      "Each API key may send a limited number of requests per minute (600 unless the server is configured otherwise). Above the limit the API answers 429 with a `Retry-After` header in seconds.",
    webhooksTitle: "Webhooks",
    webhooksText:
      "Webhooks send events (for example `contact.created`) as signed JSON POST requests to your HTTPS endpoint. Each request carries these headers:",
    headerId: "The event id. Retries and redeliveries repeat it: handle each id once.",
    headerTopic: "The event topic.",
    headerTimestamp: "Unix seconds when this attempt was signed.",
    headerSignature:
      "`sha256=` and the hex HMAC-SHA256 of `<timestamp>.<raw body>` with the webhook's secret.",
    verifyText:
      "Verify the signature over the raw request body before parsing it, compare in constant time, and reject timestamps older than five minutes. In Node.js:",
    retriesText:
      "Answer with a 2xx status within 10 seconds. Other answers are retried with growing delays for about 16 hours; after 20 failed deliveries in a row the webhook is disabled until an administrator enables it again.",
  },
  de: {
    title: "API",
    description: "Verbinde Integrationen, Skripte und KI-Agenten mit dem CRM.",
    manageKeys: "API-Schlüssel verwalten",
    manageWebhooks: "Webhooks verwalten",
    baseTitle: "Basis-URL und OpenAPI",
    baseText:
      "Alle Endpunkte liegen unter der Basis-URL unten. Das OpenAPI-Dokument beschreibt alle Endpunkte, Parameter und Antworten; damit kannst du einen Client erzeugen oder die API erkunden.",
    baseUrl: "Basis-URL",
    openapi: "OpenAPI-Dokument öffnen",
    mcpText: "KI-Agenten können mit denselben API-Schlüsseln auch den MCP-Server unter {url} nutzen.",
    authTitle: "Authentifizierung",
    authText:
      "Erstelle für jede Integration einen API-Schlüssel und sende ihn als Bearer-Token. Ein Schlüssel handelt als eigener Benutzer: Er sieht nur Datensätze, auf die er Zugriff hat (mit ihm oder allen geteilt), nie die Datensätze der Person, die ihn erstellt hat.",
    authErrors:
      "Ein fehlender, unbekannter, abgelaufener oder widerrufener Schlüssel ergibt 401. Fehlt dem Schlüssel die Berechtigung des Endpunkts oder erlaubt seine Rolle die Aktion nicht, folgt 403. API-Schlüssel können keine Konto- oder Verwaltungsendpunkte nutzen.",
    scopesTitle: "Berechtigungen und Rollen",
    scopesText:
      "Eine Anfrage braucht beides: die Berechtigung des Endpunkts und eine Rolle, die die Aktion erlaubt. Betrachter-Schlüssel können nur lesen; Mitglieds- und Manager-Schlüssel können schreiben, wo sie Zugriff haben.",
    scopeRead: "Leseberechtigung",
    scopeWrite: "Schreibberechtigung",
    requestsTitle: "Anfragen, Fehler und Seiten",
    requestsText:
      "Anfragen und Antworten sind JSON. Datumswerte sind ISO-8601-Zeichenketten in UTC. Änderungen senden die `version` des Datensatzes; hat ihn inzwischen jemand anders geändert, lautet die Antwort 409.",
    errorsText:
      "Fehler haben eine einheitliche Form: einen festen `code`, eine `message` für Menschen und bei ungültigen Eingaben (422) `fields` mit Meldungen pro Feld.",
    paginationText:
      "Listen nehmen `page` (ab 1) und `pageSize` (bis 200) sowie `q` (Suche), `sort`, `direction` und `filter` und antworten mit `items`, `total`, `page` und `pageSize`.",
    idempotencyTitle: "Sichere Wiederholungen (Idempotency-Key)",
    idempotencyText:
      "Sende bei POST-, PATCH-, PUT- und DELETE-Anfragen einen `Idempotency-Key`-Header (bis 200 Zeichen, z. B. eine UUID). Geht die Antwort verloren, sende dieselbe Anfrage mit demselben Schlüssel erneut: Du erhältst die erste Antwort mit `Idempotent-Replayed: true` statt einer zweiten Änderung.",
    idempotencyRules:
      "Schlüssel gehören zum API-Schlüssel und gelten 24 Stunden. Derselbe Schlüssel mit einer anderen Anfrage ergibt 409, ebenso eine Wiederholung, während die erste Anfrage noch läuft (warte `Retry-After` ab). Ungültige Eingaben (400, 422), Ratenbegrenzungen (429) und Serverfehler (5xx) werden nicht gespeichert; du kannst mit demselben Schlüssel erneut senden.",
    limitsTitle: "Ratenbegrenzung",
    limitsText:
      "Jeder API-Schlüssel darf pro Minute nur eine begrenzte Zahl von Anfragen senden (600, sofern der Server nicht anders eingestellt ist). Darüber antwortet die API mit 429 und einem `Retry-After`-Header in Sekunden.",
    webhooksTitle: "Webhooks",
    webhooksText:
      "Webhooks senden Ereignisse (zum Beispiel `contact.created`) als signierte JSON-POST-Anfragen an deinen HTTPS-Endpunkt. Jede Anfrage hat diese Header:",
    headerId:
      "Die Ereignis-ID. Wiederholungen und erneute Zustellungen behalten sie: Verarbeite jede ID nur einmal.",
    headerTopic: "Das Thema des Ereignisses.",
    headerTimestamp: "Unix-Sekunden, zu denen dieser Versuch signiert wurde.",
    headerSignature:
      "`sha256=` und das hexadezimale HMAC-SHA256 von `<timestamp>.<roher Body>` mit dem Geheimnis des Webhooks.",
    verifyText:
      "Prüfe die Signatur über den rohen Body, bevor du ihn verarbeitest, vergleiche in konstanter Zeit und lehne Zeitstempel ab, die älter als fünf Minuten sind. In Node.js:",
    retriesText:
      "Antworte innerhalb von 10 Sekunden mit einem 2xx-Status. Andere Antworten werden mit wachsenden Abständen etwa 16 Stunden lang wiederholt; nach 20 fehlgeschlagenen Zustellungen in Folge wird der Webhook deaktiviert, bis ihn ein Admin wieder aktiviert.",
  },
});
