import { Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/states";
import type { RelatedSectionProps } from "@/components/records/related-sections";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useContactSubmissions } from "../api";
import { messages } from "../messages";
import { OutcomeBadge } from "./labels";

/** "Form submissions" on a contact's page: what the contact sent, newest first. */
export function ContactSubmissions({ entityId }: RelatedSectionProps) {
  const t = useT(messages);
  const format = useFormatter();
  const submissions = useContactSubmissions(entityId);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("contactSection")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {submissions.isPending ? (
          <LoadingState />
        ) : submissions.isError ? (
          <ErrorState error={submissions.error} onRetry={() => void submissions.refetch()} />
        ) : submissions.data.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("contactSectionEmpty")}</p>
        ) : (
          <ul className="divide-y">
            {submissions.data.items.map((submission) => (
              <li key={submission.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <Link
                    to="/forms/$id"
                    params={{ id: submission.form.id }}
                    search={{ tab: "submissions", submission: submission.id }}
                    className="font-medium break-words underline-offset-4 hover:underline"
                  >
                    {submission.form.label}
                  </Link>
                  <div className="text-muted-foreground text-xs">
                    <time dateTime={submission.createdAt}>{format.dateTime(submission.createdAt)}</time>
                  </div>
                </div>
                {submission.contactOutcome ? <OutcomeBadge outcome={submission.contactOutcome} /> : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
