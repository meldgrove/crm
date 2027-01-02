import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";

const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: lazyPage(() => import("./home-page"), "HomePage"),
});

/** The start page. */
export const routes: AnyRoute[] = [homeRoute];
