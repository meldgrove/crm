import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { lazyPart } from "@/components/lazy-part";
import { registerRelatedSection } from "@/components/records/related-sections";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";

export const eventsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events",
  validateSearch: z.object({
    event: z.uuid().optional(),
    create: z.boolean().optional(),
    edit: z.boolean().optional(),
  }),
  component: lazyPage(() => import("./events-page"), "EventsPage"),
});
export const routes: AnyRoute[] = [eventsRoute];

registerRelatedSection({
  id: "events.contact",
  entityTypes: ["contact"],
  order: 55,
  component: lazyPart(() => import("./contact-registrations"), "ContactRegistrations"),
});
