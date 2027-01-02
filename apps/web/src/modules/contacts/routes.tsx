import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { lazyPage } from "@/lib/lazy-page";
import { parseListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";

export const CONTACT_TABS = ["overview", "timeline", "history"] as const;

export const contactsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts",
  validateSearch: parseListSearch,
  component: lazyPage(() => import("./contacts-list-page"), "ContactsListPage"),
});

export const newContactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/new",
  component: lazyPage(() => import("./contact-form"), "NewContactPage"),
});

export const editContactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/$id/edit",
  component: lazyPage(() => import("./contact-form"), "EditContactPage"),
});

export const duplicatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/duplicates",
  component: lazyPage(() => import("./duplicates-page"), "DuplicatesPage"),
});

export const contactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/$id",
  validateSearch: z.object({ tab: z.enum(CONTACT_TABS).optional().catch(undefined) }),
  component: lazyPage(() => import("./contact-page"), "ContactPage"),
});

/** Routes of the contacts module (children of the signed-in app route). */
export const routes: AnyRoute[] = [
  contactsRoute,
  newContactRoute,
  duplicatesRoute,
  contactRoute,
  editContactRoute,
];
