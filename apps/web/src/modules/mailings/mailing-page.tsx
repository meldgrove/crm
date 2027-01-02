import { useNavigate } from "@tanstack/react-router";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Page } from "@meldgrove/ui/page";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { useMailing } from "./api";
import { MailingEditor } from "./mailing-editor";
import { MailingReport, type ReportSearch } from "./mailing-report";
import type { MailingStep } from "./steps";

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
