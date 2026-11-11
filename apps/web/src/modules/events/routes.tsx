import type { AnyRoute } from "@tanstack/react-router";
import { registerRelatedSection } from "@/components/records/related-sections";
import { eventsRoute } from "./events-list-page";
import { editEventRoute, newEventRoute } from "./event-form";
import { eventRoute } from "./event-page";
import { checkInRoute } from "./check-in-page";
import { ContactRegistrations } from "./contact-registrations";

registerRelatedSection({
  id: "events.contact-registrations",
  entityTypes: ["contact"],
  order: 50,
  component: ContactRegistrations,
});

/** Routes of the events module (children of the signed-in app route). */
export const routes: AnyRoute[] = [eventsRoute, newEventRoute, eventRoute, editEventRoute, checkInRoute];
