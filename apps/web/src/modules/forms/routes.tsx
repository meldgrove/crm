import type { AnyRoute } from "@tanstack/react-router";
import { registerRelatedSection } from "@/components/records/related-sections";
import { formsRoute } from "./forms-list-page";
import { newFormRoute } from "./new-form-page";
import { formRoute } from "./form-page";
import { ContactSubmissions } from "./components/contact-submissions";

registerRelatedSection({
  id: "forms.contact-submissions",
  entityTypes: ["contact"],
  order: 60,
  component: ContactSubmissions,
});

/** Routes of the forms module (children of the signed-in app route). */
export const routes: AnyRoute[] = [formsRoute, newFormRoute, formRoute];
