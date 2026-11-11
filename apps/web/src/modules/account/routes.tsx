import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { appRoute } from "@/routes/app";
import { ACCOUNT_TABS, AccountPage } from "./account-page";

const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  validateSearch: z.object({ tab: z.enum(ACCOUNT_TABS).optional().catch(undefined) }),
  component: function AccountRoute() {
    return <AccountPage tab={accountRoute.useSearch().tab ?? "profile"} />;
  },
});

/** Routes of the account module (children of the signed-in app route). */
export const routes: AnyRoute[] = [accountRoute];
