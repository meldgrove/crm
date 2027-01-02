import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { CUSTOM_FIELD_ENTITIES } from "@crm/shared/entities";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";

export const propertiesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/properties",
  validateSearch: z.object({ type: z.enum(CUSTOM_FIELD_ENTITIES).optional().catch(undefined) }),
  component: lazyPage(() => import("./properties-page"), "PropertiesPage"),
});

/** Routes of the properties module (children of the signed-in app route). */
export const routes: AnyRoute[] = [propertiesRoute];
