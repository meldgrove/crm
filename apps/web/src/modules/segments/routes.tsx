import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SEGMENT_TYPES } from "@crm/shared/api/segments";
import { lazyPage, withPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";

const SegmentsPage = lazyPage(() => import("./segments-page"), "SegmentsPage");
const SegmentPage = lazyPage(() => import("./segment-page"), "SegmentPage");

const page = z.coerce.number().int().min(1).max(100_000).optional().catch(undefined);
const text = z.string().trim().max(200).optional().catch(undefined);

const segmentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/segments",
  validateSearch: z.object({ q: text, type: z.enum(SEGMENT_TYPES).optional().catch(undefined), page }),
  component: withPage(SegmentsPage, function SegmentsRoute() {
    return <SegmentsPage search={segmentsRoute.useSearch()} />;
  }),
});

const newSegmentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/segments/new",
  component: lazyPage(() => import("./segment-form-page"), "SegmentFormPage"),
});

const segmentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/segments/$id",
  validateSearch: z.object({ q: text, page }),
  component: withPage(SegmentPage, function SegmentRoute() {
    const { id } = segmentRoute.useParams();
    return <SegmentPage key={id} id={id} search={segmentRoute.useSearch()} />;
  }),
});

/** Routes of the segments module (children of the signed-in app route). */
export const routes: AnyRoute[] = [segmentsRoute, newSegmentRoute, segmentRoute];
