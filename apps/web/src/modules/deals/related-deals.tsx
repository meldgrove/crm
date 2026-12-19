import { useModuleEnabled } from "@/lib/modules";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { RelatedSectionProps } from "@/components/records/related-sections";
import { Button } from "@meldgrove/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { relatedDealsQuery } from "./api";
import { dealMessages } from "./messages";
import { StageBadge } from "./stage-badge";

/**
 * "Deals" on contact and organization pages: the deals linked to the
 * record that the person can read, open ones first.
 */
export function RelatedDeals({ entityType, entityId, canWrite }: RelatedSectionProps) {
  const t = useT(dealMessages);
  const format = useFormatter();
  const isMember = useHasRole("member");
  const kind = entityType === "contact" ? "contact" : "organization";
  const enabled = useModuleEnabled("deals");
  const deals = useQuery({ ...relatedDealsQuery(kind, entityId), enabled });
  if (!enabled) return null;
  const headingId = `related-deals-${entityId}`;
  return (
    <Card aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle id={headingId}>{t("relatedTitle")}</CardTitle>
        {isMember && canWrite ? (
          <CardAction>
            <Button asChild variant="outline" size="sm">
              <Link
                to="/deals/new"
                search={kind === "contact" ? { contactId: entityId } : { organizationId: entityId }}
              >
                <Plus />
                {t("newDeal")}
              </Link>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {deals.isPending ? (
          <LoadingState />
        ) : deals.isError ? (
          <ErrorState error={deals.error} onRetry={() => void deals.refetch()} />
        ) : deals.data.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noRelated")}</p>
        ) : (
          <>
            <ul className="divide-y">
              {deals.data.items.map((deal) => (
                <li key={deal.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0 flex-1">
                    <Link
                      to="/deals/$id"
                      params={{ id: deal.id }}
                      className="block truncate font-medium underline-offset-4 hover:underline"
                    >
                      {deal.title}
                    </Link>
                    <p className="text-muted-foreground truncate text-xs">
                      {[
                        deal.pipeline.label,
                        deal.role,
                        deal.closedAt
                          ? t("closedOn", { date: format.date(deal.closedAt) })
                          : deal.expectedCloseDate
                            ? t("expected", { date: format.date(deal.expectedCloseDate) })
                            : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  {deal.amount !== null ? (
                    <span className="text-sm tabular-nums">
                      {format.currency(deal.amount, deal.currency)}
                    </span>
                  ) : null}
                  <StageBadge stage={deal.stage} />
                </li>
              ))}
            </ul>
            {deals.data.total > deals.data.items.length ? (
              <p className="text-muted-foreground mt-2 text-xs">
                {t("relatedMore", { shown: deals.data.items.length, total: deals.data.total })}
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
