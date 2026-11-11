import type { AnyRoute } from "@tanstack/react-router";
import { contactsRoute } from "./contacts-list-page";
import { newContactRoute, editContactRoute } from "./contact-form";
import { contactRoute } from "./contact-page";
import { duplicatesRoute } from "./duplicates-page";

/** Routes of the contacts module (children of the signed-in app route). */
export const routes: AnyRoute[] = [
  contactsRoute,
  newContactRoute,
  duplicatesRoute,
  contactRoute,
  editContactRoute,
];
