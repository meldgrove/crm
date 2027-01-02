import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";

const importExportRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/import-export",
  beforeLoad: requireAdminPage,
  component: lazyPage(() => import("./import-export-page"), "ImportExportPage"),
});

/** Routes of the imports module (children of the signed-in app route). */
export const routes: AnyRoute[] = [importExportRoute];
