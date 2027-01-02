import { createRoute } from "@tanstack/react-router";
import { lazyPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";
export const routes = [
  createRoute({
    getParentRoute: () => appRoute,
    path: "/admin/attendance",
    beforeLoad: requireAdminPage,
    component: lazyPage(() => import("./page"), "AttendancePage"),
  }),
];
