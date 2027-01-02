import { requireSuperadminPage } from "@/modules/admin/guard";
import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";

const apiKeysRoute = createRoute({
  beforeLoad: requireSuperadminPage,
  getParentRoute: () => appRoute,
  path: "/admin/api-keys",
  component: lazyPage(() => import("./api-keys-page"), "ApiKeysPage"),
});

const developerRoute = createRoute({
  beforeLoad: requireSuperadminPage,
  getParentRoute: () => appRoute,
  path: "/admin/api",
  component: lazyPage(() => import("./developer-page"), "DeveloperPage"),
});

/** Routes of the api-keys module (children of the signed-in app route). */
export const routes: AnyRoute[] = [apiKeysRoute, developerRoute];
