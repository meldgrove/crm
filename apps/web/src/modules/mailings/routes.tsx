import { createRoute, useNavigate, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { MAILING_RECIPIENT_STATUSES, MAILING_STATUSES } from "@crm/shared/api/mailings";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Page } from "@meldgrove/ui/page";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { useMailing } from "./api";
import { MAILING_STEPS, MailingEditor, type MailingStep } from "./mailing-editor";
import { MailingReport, type ReportSearch } from "./mailing-report";
import { MailingsPage } from "./mailings-page";

const page = z.coerce.number().int().min(1).max(100_000).optional().catch(undefined);
const text = z.string().trim().max(200).optional().catch(undefined);

const mailingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mailings",
  validateSearch: z.object({ q: text, status: z.enum(MAILING_STATUSES).optional().catch(undefined), page }),
  component: function MailingsRoute() {
    return <MailingsPage search={mailingsRoute.useSearch()} />;
  },
});

const newMailingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mailings/new",
  validateSearch: z.object({ segmentId: z.uuid().optional().catch(undefined) }),
  component: function NewMailingRoute() {
    const { segmentId } = newMailingRoute.useSearch();
    return (
      <MailingEditor key={segmentId} initialSegmentId={segmentId} step="content" onStep={() => undefined} />
    );
  },
});

type MailingSearch = ReportSearch & { step?: MailingStep };

/** A draft opens in the editor; anything else shows its report. */
export function MailingPage(props: { id: string; search: MailingSearch }) {
  const tc = useT(common);
  const navigate = useNavigate();
  const mailing = useMailing(props.id);
  if (mailing.isPending) return <LoadingState />;
  if (loadFailed(mailing)) {
    return (
      <Page>
        {mailing.error instanceof ApiError && mailing.error.status === 404 ? (
          <EmptyState title={tc("notFound")} description={tc("notFoundText")} />
        ) : (
          <ErrorState error={mailing.error} onRetry={() => void mailing.refetch()} />
        )}
      </Page>
    );
  }
  if (mailing.data.status === "draft") {
    return (
      <MailingEditor
        key={mailing.data.id}
        mailing={mailing.data}
        step={props.search.step ?? "content"}
        onStep={(step) => void navigate({ to: "/mailings/$id", params: { id: props.id }, search: { step } })}
      />
    );
  }
  return <MailingReport mailing={mailing.data} search={props.search} />;
}

const mailingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mailings/$id",
  validateSearch: z.object({
    step: z.enum(MAILING_STEPS).optional().catch(undefined),
    rq: text,
    rstatus: z.enum(MAILING_RECIPIENT_STATUSES).optional().catch(undefined),
    rpage: page,
  }),
  component: function MailingRoute() {
    const { id } = mailingRoute.useParams();
    return <MailingPage key={id} id={id} search={mailingRoute.useSearch()} />;
  },
});

/** Routes of the mailings module (children of the signed-in app route). */
export const routes: AnyRoute[] = [mailingsRoute, newMailingRoute, mailingRoute];
