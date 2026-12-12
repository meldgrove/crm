import { createRoute } from "@tanstack/react-router";
import { appRoute } from "@/routes/app";
import { SwitchPage } from "./switch-page";
const switchRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings/switch",
  component: SwitchPage,
});
export const routes = [switchRoute];
