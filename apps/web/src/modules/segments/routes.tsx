import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SEGMENT_TYPES } from "@crm/shared/api/segments";
import { appRoute } from "@/routes/app";
import { SegmentsPage } from "./segments-page";
import { SegmentFormPage } from "./segment-form-page";
import { SegmentPage } from "./segment-page";

const page = z.coerce.number().int().min(1).max(100_000).optional().catch(undefined);
const text = z.string().trim().max(200).optional().catch(undefined);

const segmentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/segments",
  validateSearch: z.object({ q: text, type: z.enum(SEGMENT_TYPES).optional().catch(undefined), page }),
  component: function SegmentsRoute() {
    return <SegmentsPage search={segmentsRoute.useSearch()} />;
  },
});

const newSegmentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/segments/new",
  component: SegmentFormPage,
});

const segmentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/segments/$id",
  validateSearch: z.object({ q: text, page }),
  component: function SegmentRoute() {
    const { id } = segmentRoute.useParams();
    return <SegmentPage key={id} id={id} search={segmentRoute.useSearch()} />;
  },
});

/** Routes of the segments module (children of the signed-in app route). */
export const routes: AnyRoute[] = [segmentsRoute, newSegmentRoute, segmentRoute];
