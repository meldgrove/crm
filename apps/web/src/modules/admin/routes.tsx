import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ROLES } from "@crm/shared/roles";
import { USER_STATUSES } from "@crm/shared/api/users";
import { AUDIT_CATEGORIES } from "@crm/shared/api/audit";
import { appRoute } from "@/routes/app";
import { rootRoute } from "@/routes/root";
import { requireAdminPage, requireSuperadminPage } from "./guard";
import { UsersPage } from "./pages/users-page";
import { TeamsPage } from "./pages/teams-page";
import { TeamPage } from "./pages/team-page";
import { SettingsPage } from "./pages/settings-page";
import { AuditLogPage } from "./pages/audit-log-page";
import { StatusPage } from "./pages/status-page";
import { InvitationPage } from "./pages/invitation-page";

const page = z.coerce.number().int().min(1).max(100_000).optional().catch(undefined);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);
const short = z.string().trim().max(200).optional().catch(undefined);

const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/users",
  beforeLoad: requireAdminPage,
  validateSearch: z.object({
    q: short,
    role: z.enum(ROLES).optional().catch(undefined),
    status: z.enum(USER_STATUSES).optional().catch(undefined),
    page,
  }),
  component: function UsersRoute() {
    return <UsersPage search={usersRoute.useSearch()} />;
  },
});

const teamsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/teams",
  beforeLoad: requireAdminPage,
  component: TeamsPage,
});

const teamRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/teams/$id",
  beforeLoad: requireAdminPage,
  component: function TeamRoute() {
    return <TeamPage id={teamRoute.useParams().id} />;
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/settings",
  beforeLoad: requireAdminPage,
  component: SettingsPage,
});

const auditLogRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/audit-log",
  beforeLoad: requireSuperadminPage,
  validateSearch: z.object({
    category: z.enum(AUDIT_CATEGORIES).optional().catch(undefined),
    action: short,
    entityType: short,
    entityId: z.uuid().optional().catch(undefined),
    actorId: short,
    subjectUserId: z.uuid().optional().catch(undefined),
    from: day,
    to: day,
    page,
  }),
  component: function AuditLogRoute() {
    return <AuditLogPage search={auditLogRoute.useSearch()} />;
  },
});

const statusRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/status",
  beforeLoad: requireAdminPage,
  component: StatusPage,
});

const invitationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  component: function InvitationRoute() {
    return <InvitationPage token={invitationRoute.useParams().token} />;
  },
});

/** Routes of the admin module (children of the signed-in app route). */
export const routes: AnyRoute[] = [
  usersRoute,
  teamsRoute,
  teamRoute,
  settingsRoute,
  auditLogRoute,
  statusRoute,
];

/** Routes outside the signed-in app (children of the root route), e.g. accepting an invitation. */
export const publicRoutes: AnyRoute[] = [invitationRoute];
