import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { lazyPage, withPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";
import { ACCOUNT_TABS } from "./tabs";

const HubConsentPage = lazyPage(() => import("./components/hub"), "HubConsentPage");
const AccountPage = lazyPage(() => import("./account-page"), "AccountPage");

const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  validateSearch: z.object({ tab: z.enum(ACCOUNT_TABS).optional().catch(undefined) }),
  component: withPage(AccountPage, function AccountRoute() {
    return <AccountPage tab={accountRoute.useSearch().tab ?? "profile"} />;
  }),
});

const hubConsentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings/hub/$requestId",
  component: withPage(HubConsentPage, function HubConsentRoute() {
    return <HubConsentPage requestId={hubConsentRoute.useParams().requestId} />;
  }),
});

/** Routes of the account module (children of the signed-in app route). */
export const routes: AnyRoute[] = [accountRoute, hubConsentRoute];
