import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute } from "@/routes/app";
import { HomePage } from "./home-page";

const homeRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: HomePage });

/** The start page. */
export const routes: AnyRoute[] = [homeRoute];
