import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { MAILING_RECIPIENT_STATUSES, MAILING_STATUSES } from "@crm/shared/api/mailings";
import { lazyPage, withPage } from "@/lib/lazy-page";
import { appRoute } from "@/routes/app";
import { MAILING_STEPS } from "./steps";

const MailingsPage = lazyPage(() => import("./mailings-page"), "MailingsPage");
const MailingEditor = lazyPage(() => import("./mailing-editor"), "MailingEditor");
const MailingPage = lazyPage(() => import("./mailing-page"), "MailingPage");

const page = z.coerce.number().int().min(1).max(100_000).optional().catch(undefined);
const text = z.string().trim().max(200).optional().catch(undefined);

const mailingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mailings",
  validateSearch: z.object({ q: text, status: z.enum(MAILING_STATUSES).optional().catch(undefined), page }),
  component: withPage(MailingsPage, function MailingsRoute() {
    return <MailingsPage search={mailingsRoute.useSearch()} />;
  }),
});

const newMailingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mailings/new",
  validateSearch: z.object({ segmentId: z.uuid().optional().catch(undefined) }),
  component: withPage(MailingEditor, function NewMailingRoute() {
    const { segmentId } = newMailingRoute.useSearch();
    return (
      <MailingEditor key={segmentId} initialSegmentId={segmentId} step="content" onStep={() => undefined} />
    );
  }),
});

const mailingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mailings/$id",
  validateSearch: z.object({
    step: z.enum(MAILING_STEPS).optional().catch(undefined),
    rq: text,
    rstatus: z.enum(MAILING_RECIPIENT_STATUSES).optional().catch(undefined),
    rpage: page,
  }),
  component: withPage(MailingPage, function MailingRoute() {
    const { id } = mailingRoute.useParams();
    return <MailingPage key={id} id={id} search={mailingRoute.useSearch()} />;
  }),
});

/** Routes of the mailings module (children of the signed-in app route). */
export const routes: AnyRoute[] = [mailingsRoute, newMailingRoute, mailingRoute];
