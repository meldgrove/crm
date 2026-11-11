import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";
import { ImportExportPage } from "./import-export-page";

const importExportRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/import-export",
  beforeLoad: requireAdminPage,
  component: ImportExportPage,
});

/** Routes of the imports module (children of the signed-in app route). */
export const routes: AnyRoute[] = [importExportRoute];
