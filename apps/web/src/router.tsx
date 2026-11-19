import { createRouter } from "@tanstack/react-router";
import { queryClient } from "@/lib/query";
import { rootRoute } from "@/routes/root";
import { appRoute } from "@/routes/app";
import { loginRoute } from "@/routes/auth/login";
import { twoFactorRoute } from "@/routes/auth/two-factor";
import { setupRoute } from "@/routes/auth/setup";
import { forgotPasswordRoute, resetPasswordRoute } from "@/routes/auth/password";
import { appRoutes, publicRoutes } from "@/modules";
import { LoadingState } from "@meldgrove/ui/states";

const routeTree = rootRoute.addChildren([
  loginRoute,
  twoFactorRoute,
  setupRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  ...publicRoutes,
  appRoute.addChildren(appRoutes),
]);

export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: () => <LoadingState />,
  scrollRestoration: true,
});
