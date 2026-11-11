import { useState } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, GitMerge } from "lucide-react";
import type { DuplicateCandidate } from "@crm/shared/api/contacts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { appRoute } from "@/routes/app";
import { duplicatesQuery } from "./api";
import { MergeDialog } from "./merge-dialog";
import { contactMessages } from "./messages";

function Person({ person }: { person: DuplicateCandidate["contact"] }) {
  return (
    <div className="flex min-w-0 flex-col">
      <Link to={`/contacts/${person.id}`} className="truncate font-medium underline-offset-4 hover:underline">
        {person.name}
      </Link>
      <span className="text-muted-foreground truncate text-sm">{person.email ?? "—"}</span>
    </div>
  );
}

function DuplicatesPage() {
  const t = useT(contactMessages);
  const isMember = useHasRole("member");
  const duplicates = useQuery(duplicatesQuery);
  const [reviewing, setReviewing] = useState<DuplicateCandidate | null>(null);

  return (
    <Page>
      <Link
        to="/contacts"
        className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-sm"
      >
        <ChevronLeft className="size-4" />
        {t("allContacts")}
      </Link>
      <PageHeader title={t("duplicatesTitle")} description={t("duplicatesDescription")} />
      {duplicates.isPending ? (
        <LoadingState />
      ) : duplicates.isError ? (
        <ErrorState error={duplicates.error} onRetry={() => void duplicates.refetch()} />
      ) : duplicates.data.length === 0 ? (
        <EmptyState title={t("noDuplicates")} description={t("noDuplicatesText")} />
      ) : (
        <ul className="flex flex-col gap-3">
          {duplicates.data.map((pair) => (
            <li key={`${pair.contact.id}:${pair.duplicate.id}`}>
              <Card className="py-4">
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                    <Person person={pair.contact} />
                    <Person person={pair.duplicate} />
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{t(`reason_${pair.reason}`)}</Badge>
                    {isMember ? (
                      <Button type="button" size="sm" variant="outline" onClick={() => setReviewing(pair)}>
                        <GitMerge />
                        {t("review")}
                      </Button>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {reviewing ? (
        <MergeDialog pair={reviewing} open onOpenChange={(open) => !open && setReviewing(null)} />
      ) : null}
    </Page>
  );
}

export const duplicatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/duplicates",
  component: DuplicatesPage,
});
