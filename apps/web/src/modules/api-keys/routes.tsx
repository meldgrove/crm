import { requireSuperadminPage } from "@/modules/admin/guard";
import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute } from "@/routes/app";
import { ApiKeysPage } from "./api-keys-page";
import { DeveloperPage } from "./developer-page";

const apiKeysRoute = createRoute({
  beforeLoad: requireSuperadminPage,
  getParentRoute: () => appRoute,
  path: "/admin/api-keys",
  component: ApiKeysPage,
});

const developerRoute = createRoute({
  beforeLoad: requireSuperadminPage,
  getParentRoute: () => appRoute,
  path: "/admin/api",
  component: DeveloperPage,
});

/** Routes of the api-keys module (children of the signed-in app route). */
export const routes: AnyRoute[] = [apiKeysRoute, developerRoute];
