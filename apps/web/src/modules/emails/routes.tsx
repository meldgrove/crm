import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { EMAIL_DIRECTIONS, SUPPRESSION_REASONS } from "@crm/shared/api/email";
import { lazyPage, withPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";

const EmailsPage = lazyPage(() => import("./pages/emails-page"), "EmailsPage");
const EmailDetailPage = lazyPage(() => import("./pages/email-detail-page"), "EmailDetailPage");
const TemplatesPage = lazyPage(() => import("./pages/templates-page"), "TemplatesPage");
const EmailAccountsPage = lazyPage(() => import("./pages/email-accounts-page"), "EmailAccountsPage");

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
  component: withPage(EmailsPage, function EmailsRoute() {
    return <EmailsPage search={emailsRoute.useSearch()} />;
  }),
});

const templatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/emails/templates",
  validateSearch: z.object({
    q: text,
    category: z.string().trim().max(100).optional().catch(undefined),
    page,
  }),
  component: withPage(TemplatesPage, function TemplatesRoute() {
    return <TemplatesPage search={templatesRoute.useSearch()} />;
  }),
});

const emailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/emails/$id",
  component: withPage(EmailDetailPage, function EmailRoute() {
    const { id } = emailRoute.useParams();
    return <EmailDetailPage key={id} id={id} />;
  }),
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
  component: withPage(EmailAccountsPage, function EmailAccountsRoute() {
    return <EmailAccountsPage search={accountsRoute.useSearch()} />;
  }),
});

/** Routes of the emails module (children of the signed-in app route). */
export const routes: AnyRoute[] = [emailsRoute, templatesRoute, emailRoute, accountsRoute];
