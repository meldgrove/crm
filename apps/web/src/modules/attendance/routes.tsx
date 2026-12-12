import { createRoute } from "@tanstack/react-router";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";
import { AttendancePage } from "./page";
export const routes = [
  createRoute({
    getParentRoute: () => appRoute,
    path: "/admin/attendance",
    beforeLoad: requireAdminPage,
    component: AttendancePage,
  }),
];
