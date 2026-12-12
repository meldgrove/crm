import { qualityRoute } from "./quality";
import type { AnyRoute } from "@tanstack/react-router";
import { organizationsRoute } from "./organizations-list-page";
import { editOrganizationRoute, newOrganizationRoute } from "./organization-form";
import { organizationRoute } from "./organization-page";

/** Routes of the organizations module (children of the signed-in app route). */
export const routes: AnyRoute[] = [
  organizationsRoute,
  qualityRoute,
  newOrganizationRoute,
  organizationRoute,
  editOrganizationRoute,
];
