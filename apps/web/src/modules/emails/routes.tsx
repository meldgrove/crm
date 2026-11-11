import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { EMAIL_DIRECTIONS, SUPPRESSION_REASONS } from "@crm/shared/api/email";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";
import { EmailsPage } from "./pages/emails-page";
import { EmailDetailPage } from "./pages/email-detail-page";
import { TemplatesPage } from "./pages/templates-page";
import { EmailAccountsPage } from "./pages/email-accounts-page";

const page = z.coerce.number().int().min(1).max(100_000).optional().catch(undefined);
const text = z.string().trim().max(200).optional().catch(undefined);

const emailsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/emails",
  validateSearch: z.object({
    q: text,
    direction: z.enum(EMAIL_DIRECTIONS).optional().catch(undefined),
    page,
  }),
  component: function EmailsRoute() {
    return <EmailsPage search={emailsRoute.useSearch()} />;
  },
});

const templatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/emails/templates",
  validateSearch: z.object({
    q: text,
    category: z.string().trim().max(100).optional().catch(undefined),
    page,
  }),
  component: function TemplatesRoute() {
    return <TemplatesPage search={templatesRoute.useSearch()} />;
  },
});

const emailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/emails/$id",
  component: function EmailRoute() {
    const { id } = emailRoute.useParams();
    return <EmailDetailPage key={id} id={id} />;
  },
});

const accountsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/email-accounts",
  beforeLoad: requireAdminPage,
  validateSearch: z.object({
    tab: z.enum(["accounts", "suppressions"]).optional().catch(undefined),
    q: text,
    reason: z.enum(SUPPRESSION_REASONS).optional().catch(undefined),
    page,
  }),
  component: function EmailAccountsRoute() {
    return <EmailAccountsPage search={accountsRoute.useSearch()} />;
  },
});

/** Routes of the emails module (children of the signed-in app route). */
export const routes: AnyRoute[] = [emailsRoute, templatesRoute, emailRoute, accountsRoute];
