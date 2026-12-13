import { requireSuperadminPage } from "@/modules/admin/guard";
import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { WEBHOOK_DELIVERY_STATUSES } from "@crm/shared/api/webhooks";
import { appRoute } from "@/routes/app";
import { WebhooksPage } from "./webhooks-page";
import { WebhookDetailPage } from "./webhook-detail-page";

const webhooksRoute = createRoute({
  beforeLoad: requireSuperadminPage,
  getParentRoute: () => appRoute,
  path: "/admin/webhooks",
  component: WebhooksPage,
});

const detailSearchSchema = z.object({
  page: z.coerce.number().int().min(1).optional().catch(undefined),
  status: z.enum(WEBHOOK_DELIVERY_STATUSES).optional().catch(undefined),
  /** The delivery shown in the side sheet. */
  delivery: z.uuid().optional().catch(undefined),
});

export const webhookDetailRoute = createRoute({
  beforeLoad: requireSuperadminPage,
  getParentRoute: () => appRoute,
  path: "/admin/webhooks/$id",
  validateSearch: (search) => detailSearchSchema.parse(search),
  component: WebhookDetailPage,
});

/** Routes of the webhooks module (children of the signed-in app route). */
export const routes: AnyRoute[] = [webhooksRoute, webhookDetailRoute];
