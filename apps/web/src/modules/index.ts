import { routes as switcherRoutes } from "./switcher/routes";
import type { AnyRoute } from "@tanstack/react-router";
import { routes as attendance } from "./attendance/routes";
import { routes as home } from "./home/routes";
import { routes as contacts } from "./contacts/routes";
import { routes as organizations } from "./organizations/routes";
import { routes as deals } from "./deals/routes";
import { routes as forms } from "./forms/routes";
import { routes as segments } from "./segments/routes";
import { routes as mailings } from "./mailings/routes";
import { routes as emails } from "./emails/routes";
import { routes as account } from "./account/routes";
import { routes as admin } from "./admin/routes";
import { routes as properties } from "./properties/routes";
import { routes as apiKeys } from "./api-keys/routes";
import { routes as webhooks } from "./webhooks/routes";
import { routes as imports } from "./imports/routes";
import { publicRoutes as adminPublic } from "./admin/routes";

/** Routes of every module inside the signed-in app. Add new modules here. */
export const appRoutes: AnyRoute[] = [
  ...switcherRoutes,
  ...home,
  ...attendance,
  ...contacts,
  ...organizations,
  ...deals,
  ...forms,
  ...segments,
  ...mailings,
  ...emails,
  ...account,
  ...admin,
  ...properties,
  ...apiKeys,
  ...webhooks,
  ...imports,
];

/** Routes outside the signed-in app. */
export const publicRoutes: AnyRoute[] = [...adminPublic];
