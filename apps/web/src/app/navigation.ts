import type { Role } from "@crm/shared/roles";
import { defineMessages } from "@/i18n";

export const navMessages = defineMessages({
  en: {
    workspace: "Workspace",
    outreach: "Outreach",
    admin: "Administration",
    overview: "Overview",
    contacts: "Contacts",
    organizations: "Organizations",
    deals: "Deals",
    meetings: "Meetings",
    events: "Events",
    forms: "Forms",
    segments: "Segments",
    mailings: "Mailings",
    emails: "Emails",
    users: "Users",
    teams: "Teams",
    properties: "Properties",
    pipelines: "Pipelines",
    emailAccounts: "Email accounts",
    apiKeys: "API keys",
    webhooks: "Webhooks",
    api: "API",
    importExport: "Import & export",
    auditLog: "Audit log",
    settings: "Settings",
    status: "Status",
    // Breadcrumbs of pages below the sidebar items: the pages' own titles.
    newContact: "New contact",
    newOrganization: "New organization",
    newDeal: "New deal",
    newMeeting: "New meeting",
    newEvent: "New event",
    newForm: "New form",
    newSegment: "New segment",
    newMailing: "New mailing",
    duplicates: "Duplicates",
    templates: "Templates",
    edit: "Edit",
    checkIn: "Check-in",
    noSubject: "(no subject)",
  },
  de: {
    workspace: "Arbeitsbereich",
    outreach: "Kommunikation",
    admin: "Verwaltung",
    overview: "Übersicht",
    contacts: "Kontakte",
    organizations: "Organisationen",
    deals: "Deals",
    meetings: "Termine",
    events: "Veranstaltungen",
    forms: "Formulare",
    segments: "Segmente",
    mailings: "Mailings",
    emails: "E-Mails",
    users: "Benutzer",
    teams: "Teams",
    properties: "Eigenschaften",
    pipelines: "Pipelines",
    emailAccounts: "E-Mail-Konten",
    apiKeys: "API-Schlüssel",
    webhooks: "Webhooks",
    api: "API",
    importExport: "Import & Export",
    auditLog: "Protokoll",
    settings: "Einstellungen",
    status: "Status",
    newContact: "Neuer Kontakt",
    newOrganization: "Neue Organisation",
    newDeal: "Neuer Deal",
    newMeeting: "Neuer Termin",
    newEvent: "Neue Veranstaltung",
    newForm: "Neues Formular",
    newSegment: "Neues Segment",
    newMailing: "Neues Mailing",
    duplicates: "Duplikate",
    templates: "Vorlagen",
    edit: "Bearbeiten",
    checkIn: "Check-in",
    noSubject: "(kein Betreff)",
  },
});

export type NavKey = keyof typeof navMessages.en;
/**
 * `shortcut`: "G then this letter" opens the page (main pages only, each
 * letter once; "o" is the start page). `newKey`: the title of its "new" page,
 * for the breadcrumbs.
 */
export type NavItem = { key: NavKey; to: string; minRole?: Role; shortcut?: string; newKey?: NavKey };
export type NavGroup = { key: NavKey; items: NavItem[]; minRole?: Role };

/**
 * The sidebar, as text. Each module's list page lives at the `to` path. The
 * search sits above it in the frame; the main actions ("New contact", …) sit
 * in the page headers.
 */
export const NAVIGATION: NavGroup[] = [
  {
    key: "workspace",
    items: [
      { key: "overview", to: "/", shortcut: "o" },
      { key: "contacts", to: "/contacts", shortcut: "c", newKey: "newContact" },
      { key: "organizations", to: "/organizations", newKey: "newOrganization" },
      { key: "deals", to: "/deals", shortcut: "d", newKey: "newDeal" },
      { key: "meetings", to: "/meetings", newKey: "newMeeting" },
      { key: "events", to: "/events", shortcut: "e", newKey: "newEvent" },
      { key: "forms", to: "/forms", newKey: "newForm" },
    ],
  },
  {
    key: "outreach",
    items: [
      { key: "segments", to: "/segments", newKey: "newSegment" },
      { key: "mailings", to: "/mailings", shortcut: "m", newKey: "newMailing" },
      { key: "emails", to: "/emails" },
    ],
  },
  {
    key: "admin",
    minRole: "admin",
    items: [
      { key: "users", to: "/admin/users" },
      { key: "teams", to: "/admin/teams" },
      { key: "properties", to: "/admin/properties" },
      { key: "pipelines", to: "/admin/pipelines" },
      { key: "emailAccounts", to: "/admin/email-accounts" },
      { key: "apiKeys", to: "/admin/api-keys" },
      { key: "webhooks", to: "/admin/webhooks" },
      { key: "api", to: "/admin/api" },
      { key: "importExport", to: "/admin/import-export" },
      { key: "auditLog", to: "/admin/audit-log" },
      { key: "settings", to: "/admin/settings" },
      { key: "status", to: "/admin/status" },
    ],
  },
];

/** Pages below a sidebar item that are neither a record nor its "new" page. */
const SUB_PAGES: Record<string, NavKey> = {
  "/contacts/duplicates": "duplicates",
  "/emails/templates": "templates",
};

/** Pages of a record: its page, and the pages below it. */
const RECORD_PAGES: Record<string, NavKey> = { edit: "edit", "check-in": "checkIn" };

export type Crumb = { label: string; href?: string };

/** A sidebar item in the frame, with the title of its "new" page. */
export type CrumbItem = { label: string; href: string; newLabel?: string };

/** The sidebar item a path belongs to: the longest one it starts with ("/" only on itself). */
function itemOf(pathname: string, items: CrumbItem[]): CrumbItem | undefined {
  return items
    .filter((item) =>
      item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`),
    )
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/**
 * The record a path shows, if any: the sidebar item it belongs to and the
 * id after it ("/contacts/<id>", "/events/<id>/check-in").
 */
export function recordOf(pathname: string, items: CrumbItem[]): { itemHref: string; id: string } | null {
  const item = itemOf(pathname, items);
  if (!item || item.href === "/") return null;
  const [id] = pathname.slice(item.href.length + 1).split("/");
  if (!id || id === "new" || SUB_PAGES[`${item.href}/${id}`]) return null;
  return { itemHref: item.href, id };
}

/**
 * Where a page sits: the sidebar item it belongs to, then the record by its
 * name (the CRM's records have no short numbers) and the page below it.
 * `recordName` is the name of the record the path shows, once loaded.
 */
export function breadcrumbsFor(
  pathname: string,
  context: {
    items: CrumbItem[];
    label: (key: NavKey) => string;
    /** The person's settings page, outside the sidebar. */
    settings: { href: string; label: string };
    recordName?: string;
  },
): Crumb[] {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === context.settings.href) return [{ label: context.settings.label }];
  const item = itemOf(path, context.items);
  if (!item) return [];
  if (path === item.href) return [{ label: item.label }];
  const parent = { label: item.label, href: item.href };
  const [first, below] = path.slice(item.href.length + 1).split("/");
  if (first === "new") return item.newLabel ? [parent, { label: item.newLabel }] : [parent];
  const subPage = SUB_PAGES[`${item.href}/${first}`];
  if (subPage) return [parent, { label: context.label(subPage) }];
  const recordPage = below ? RECORD_PAGES[below] : undefined;
  const name = context.recordName;
  if (!recordPage) return name ? [parent, { label: name }] : [parent];
  const page = { label: context.label(recordPage) };
  return name ? [parent, { label: name, href: `${item.href}/${first}` }, page] : [parent, page];
}
