import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { lazyPage } from "@/lib/lazy-page";
import { parseListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";

export const ORGANIZATION_TABS = ["overview", "timeline", "history"] as const;

export const organizationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations",
  validateSearch: parseListSearch,
  component: lazyPage(() => import("./organizations-list-page"), "OrganizationsListPage"),
});

export const qualityRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/data-quality",
  component: lazyPage(() => import("./quality"), "QualityPage"),
});

export const newOrganizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations/new",
  validateSearch: z.object({ parent: z.uuid().optional().catch(undefined) }),
  component: lazyPage(() => import("./organization-form"), "NewOrganizationPage"),
});

export const editOrganizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations/$id/edit",
  component: lazyPage(() => import("./organization-form"), "EditOrganizationPage"),
});

export const organizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations/$id",
  validateSearch: z.object({ tab: z.enum(ORGANIZATION_TABS).optional().catch(undefined) }),
  component: lazyPage(() => import("./organization-page"), "OrganizationPage"),
});

/** Routes of the organizations module (children of the signed-in app route). */
export const routes: AnyRoute[] = [
  organizationsRoute,
  qualityRoute,
  newOrganizationRoute,
  organizationRoute,
  editOrganizationRoute,
];
