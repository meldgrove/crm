import type { AnyRoute } from "@tanstack/react-router";
import { registerRelatedSection } from "@/components/records/related-sections";
import { dealsRoute } from "./deals-page";
import { editDealRoute, newDealRoute } from "./deal-form";
import { dealRoute } from "./deal-page";
import { pipelinesRoute } from "./pipelines-page";
import { RelatedDeals } from "./related-deals";

registerRelatedSection({
  id: "deals.related",
  entityTypes: ["contact", "organization"],
  order: 50,
  component: RelatedDeals,
});

/** Routes of the deals module (children of the signed-in app route), including Administration → Pipelines. */
export const routes: AnyRoute[] = [dealsRoute, newDealRoute, dealRoute, editDealRoute, pipelinesRoute];
