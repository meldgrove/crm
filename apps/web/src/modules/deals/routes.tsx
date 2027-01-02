import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { lazyPart } from "@/components/lazy-part";
import { registerRelatedSection } from "@/components/records/related-sections";
import { lazyPage } from "@/lib/lazy-page";
import { requireAdminPage } from "@/modules/admin/guard";
import { appRoute } from "@/routes/app";
import { parseDealsSearch } from "./deals-search";

export const DEAL_TABS = ["overview", "stages", "timeline", "history"] as const;
const optionalId = z.uuid().optional().catch(undefined);

export const dealsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals",
  validateSearch: parseDealsSearch,
  component: lazyPage(() => import("./deals-page"), "DealsPage"),
});

export const newDealRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals/new",
  validateSearch: z.object({
    pipelineId: optionalId,
    stageId: optionalId,
    organizationId: optionalId,
    contactId: optionalId,
  }),
  component: lazyPage(() => import("./deal-form"), "NewDealPage"),
});

export const editDealRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals/$id/edit",
  component: lazyPage(() => import("./deal-form"), "EditDealPage"),
});

export const dealRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals/$id",
  validateSearch: z.object({ tab: z.enum(DEAL_TABS).optional().catch(undefined) }),
  component: lazyPage(() => import("./deal-page"), "DealPage"),
});

export const pipelinesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/pipelines",
  beforeLoad: requireAdminPage,
  component: lazyPage(() => import("./pipelines-page"), "PipelinesPage"),
});

registerRelatedSection({
  id: "deals.related",
  entityTypes: ["contact", "organization"],
  order: 50,
  component: lazyPart(() => import("./related-deals"), "RelatedDeals"),
});

/** Routes of the deals module (children of the signed-in app route), including Administration → Pipelines. */
export const routes: AnyRoute[] = [dealsRoute, newDealRoute, dealRoute, editDealRoute, pipelinesRoute];
