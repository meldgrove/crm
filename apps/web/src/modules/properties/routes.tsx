import type { AnyRoute } from "@tanstack/react-router";
import { propertiesRoute } from "./properties-page";

/** Routes of the properties module (children of the signed-in app route). */
export const routes: AnyRoute[] = [propertiesRoute];
