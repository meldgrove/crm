import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { FORM_STATUSES } from "@crm/shared/api/forms";
import { lazyPart } from "@/components/lazy-part";
import { registerRelatedSection } from "@/components/records/related-sections";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";

export const FORM_TABS = ["build", "settings", "submissions", "share"] as const;

export const formsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms",
  validateSearch: z.object({
    q: z.string().max(200).optional().catch(undefined),
    status: z.enum(FORM_STATUSES).optional().catch(undefined),
    page: z.coerce.number().int().min(1).optional().catch(undefined),
  }),
  component: lazyPage(() => import("./forms-list-page"), "FormsListPage"),
});

export const newFormRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms/new",
  component: lazyPage(() => import("./new-form-page"), "NewFormPage"),
});

export const formRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms/$id",
  validateSearch: z.object({
    tab: z.enum(FORM_TABS).optional().catch(undefined),
    /** The submission shown in the side sheet. */
    submission: z.uuid().optional().catch(undefined),
  }),
  component: lazyPage(() => import("./form-page"), "FormPage"),
});

registerRelatedSection({
  id: "forms.contact-submissions",
  entityTypes: ["contact"],
  order: 60,
  component: lazyPart(() => import("./components/contact-submissions"), "ContactSubmissions"),
});

/** Routes of the forms module (children of the signed-in app route). */
export const routes: AnyRoute[] = [formsRoute, newFormRoute, formRoute];
