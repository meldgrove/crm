import { useState } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Copy, ListChecks, Mail, Globe } from "lucide-react";
import type { FilterState } from "@crm/shared/filters";
import type { OrganizationDuplicates, OrganizationPair } from "@crm/shared/api/organizations";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { Button } from "@meldgrove/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@meldgrove/ui/card";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useRecordList } from "@/components/records/hooks";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { duplicatesQuery } from "@/modules/contacts/api";
import { appRoute } from "@/routes/app";
import { OrganizationMergeDialog } from "./merge-dialog";
import { organizationMessages } from "./messages";

function missing(...fields: string[]): FilterState {
  return {
    connector: "and",
    groups: [{ connector: "and", rules: fields.map((field) => ({ field, operator: "is_empty" })) }],
  };
}
const noEmail = missing("email", "additionalEmails");
const noWebsite = missing("website");

export function QualityLink() {
  const t = useT(organizationMessages);
  return (
    <Button size="sm" variant="outline" asChild>
      <Link to="/data-quality">
        <ListChecks />
        {t("quality")}
      </Link>
    </Button>
  );
}

function QualityPage() {
  const t = useT(organizationMessages);
  const format = useFormatter();
  const member = useHasRole("member");
  const [pair, setPair] = useState<OrganizationPair | null>(null);
  const people = useRecordList("contact", { filter: JSON.stringify(noEmail), pageSize: 1 });
  const groups = useRecordList("organization", { filter: JSON.stringify(noWebsite), pageSize: 1 });
  const contacts = useQuery(duplicatesQuery);
  const pairs = useQuery({
    queryKey: ["organizations", "duplicates"],
    queryFn: ({ signal }) => api.get<OrganizationDuplicates>("/organizations/duplicates", undefined, signal),
  });
  const shortcuts = [
    {
      label: t("missingEmail"),
      icon: Mail,
      to: "/contacts",
      filter: noEmail,
      query: people,
      count: people.data?.total,
    },
    {
      label: t("missingWebsite"),
      icon: Globe,
      to: "/organizations",
      filter: noWebsite,
      query: groups,
      count: groups.data?.total,
    },
    {
      label: t("possibleContacts"),
      icon: Copy,
      to: "/contacts/duplicates",
      filter: undefined,
      query: contacts,
      count: contacts.data?.length,
    },
  ] as const;
  return (
    <Page>
      <PageHeader title={t("quality")} description={t("qualityHint")} />
      <div className="grid gap-4 md:grid-cols-3">
        {shortcuts.map(({ label, icon: Icon, to, filter, query, count }) => (
          <Card key={to}>
            <CardContent>
              {query.isError ? (
                <ErrorState error={query.error} onRetry={() => void query.refetch()} />
              ) : (
                <Link to={to} search={filter ? { filter } : undefined} className="group flex flex-col gap-3">
                  <span className="flex items-center justify-between">
                    <Icon className="text-muted-foreground size-5" />
                    <ArrowRight className="size-4" />
                  </span>
                  <span className="text-3xl font-semibold tabular-nums">
                    {count === undefined ? "…" : format.number(count)}
                  </span>
                  <span className="text-sm group-hover:underline">{label}</span>
                </Link>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("organizationPairs")}</CardTitle>
          <CardDescription>{t("pairHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          {pairs.isPending ? (
            <LoadingState />
          ) : pairs.isError ? (
            <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} />
          ) : pairs.data.items.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("noPairs")}</p>
          ) : (
            <ul className="divide-y">
              {pairs.data.items.map(({ first, second, reason }) => (
                <li
                  key={first.id + second.id}
                  className="grid items-center gap-3 py-3 text-sm sm:grid-cols-[1fr_1fr_auto_auto]"
                >
                  {[first, second].map((ref) => (
                    <Link
                      className="font-medium break-words hover:underline"
                      key={ref.id}
                      to="/organizations/$id"
                      params={{ id: ref.id }}
                    >
                      {ref.label}
                    </Link>
                  ))}
                  <span className="text-muted-foreground">{t(`reason_${reason}`)}</span>
                  {member ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setPair({ targetId: first.id, sourceId: second.id })}
                    >
                      {t("reviewPair")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {pair ? <OrganizationMergeDialog pair={pair} close={() => setPair(null)} /> : null}
    </Page>
  );
}

export const qualityRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/data-quality",
  component: QualityPage,
});
