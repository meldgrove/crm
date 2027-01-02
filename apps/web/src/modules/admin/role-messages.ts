import { defineMessages } from "@/i18n";

/** Roles and team roles, shared by the admin pages and the layout. */
export const roleMessages = defineMessages({
  en: {
    viewer: "Viewer",
    member: "Member",
    manager: "Manager",
    admin: "Administrator",
    viewerText: "Reads records they have access to; changes nothing.",
    memberText: "Creates and edits their own and their teams' records.",
    managerText: "Like members, and manages every record of their teams.",
    adminText: "Manages records, users and organisation settings.",
    superadmin: "Superadmin",
    superadminText: "Also manages integrations, software updates and the audit log.",
    teamMember: "Member",
    teamLead: "Lead",
  },
  de: {
    viewer: "Lesend",
    member: "Mitglied",
    manager: "Leitung",
    admin: "Administration",
    viewerText: "Liest Datensätze, auf die Zugriff besteht; ändert nichts.",
    memberText: "Legt eigene und Team-Datensätze an und bearbeitet sie.",
    managerText: "Wie Mitglieder, verwaltet zusätzlich alle Datensätze der eigenen Teams.",
    adminText: "Verwaltet Datensätze, Benutzer und Organisationseinstellungen.",
    superadmin: "Superadmin",
    superadminText: "Verwaltet auch Integrationen, Updates und das Protokoll.",
    teamMember: "Mitglied",
    teamLead: "Teamleitung",
  },
});
