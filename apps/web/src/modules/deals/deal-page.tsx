import { RecordFollowUp } from "@/modules/follow-ups/record-follow-up";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HandCoins } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { Page } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { AttributionLine } from "@/components/records/attribution-line";
import { useFieldCatalog } from "@/components/records/hooks";
import { editableRecord, PropertiesPanel, RecordFields } from "@/components/records/properties-panel";
import { RecordDetailLayout, RecordHeader } from "@/components/records/record-header";
import { RelatedSections } from "@/components/records/related-sections";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { recordUnavailable, detailValues } from "@/lib/records";
import { RecordTimeline } from "@/modules/activities/components/record-timeline";
import { RecordHistory } from "@/modules/admin/components/record-history";
import { appRoute } from "@/routes/app";
import { DETAIL_FIELDS, dealKeys, dealQuery, pipelinesQuery } from "./api";
import { DealContacts } from "./deal-contacts";
import { dealMessages } from "./messages";
import { StageBadge } from "./stage-badge";
import { StageHistory } from "./stage-history";
import { StageProgress } from "./stage-progress";

const TABS = ["overview", "stages", "timeline", "history"] as const;
type Tab = (typeof TABS)[number];

function DealPage() {
  const t = useT(dealMessages);
  const format = useFormatter();
  const { id } = dealRoute.useParams();
  const { tab = "overview" } = dealRoute.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const isAdmin = useHasRole("admin");
  const canReadHistory = useHasRole("superadmin");
  const deal = useQuery(dealQuery(id));
  const pipelines = useQuery(pipelinesQuery);
  const catalog = useFieldCatalog("deal");

  if (deal.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (!deal.data || recordUnavailable(deal.error)) {
    return (
      <Page>
        <ErrorState error={deal.error} onRetry={() => void deal.refetch()} />
      </Page>
    );
  }

  const record = deal.data;
  const canWrite = isMember && levelAtLeast(record.access, "write") && !record.deletedAt;
  // Relation fields show a reference (name and link), not the bare id.
  const values = { ...detailValues(record), organizationId: record.organization };
  const editable = editableRecord(record, values);
  // Only won and lost deals have a close date.
  const detailFields = DETAIL_FIELDS.filter(
    (key) => key !== "closedAt" || record.stage.kind !== "open",
  ).flatMap((key) => catalog.data?.fields.find((field) => field.key === key) ?? []);
  const pipeline = pipelines.data?.find((candidate) => candidate.id === record.pipelineId);
  const activeTab: Tab = tab === "history" && !canReadHistory ? "overview" : tab;

  const restore = async () => {
    try {
      await api.post(`/deals/${record.id}/restore`);
      toast.success(t("restored"));
      await queryClient.invalidateQueries({ queryKey: dealKeys.all });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async () => {
    try {
      await api.delete(`/deals/${record.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    queryClient.removeQueries({ queryKey: dealKeys.detail(record.id) });
    void queryClient.invalidateQueries({ queryKey: dealKeys.all });
    toast.success(t("deleted", { name: record.title }), {
      action: isAdmin ? { label: t("undo"), onClick: () => void restore() } : undefined,
    });
    await navigate({ to: "/deals", search: { pipelineId: record.pipelineId }, ignoreBlocker: true });
  };

  return (
    <RecordDetailLayout
      header={
        <div className="flex flex-col gap-4">
          <RecordHeader
            entityType="deal"
            id={record.id}
            name={record.title}
            access={record.access}
            back={{ to: "/deals", label: t("allDeals") }}
            media={
              <div className="bg-muted text-muted-foreground flex size-12 shrink-0 items-center justify-center rounded-full">
                <HandCoins className="size-6" aria-hidden />
              </div>
            }
            badges={<StageBadge stage={record.stage} />}
            subtitle={[
              record.pipeline.label,
              record.organization?.label,
              record.amount !== null ? format.currency(record.amount, record.currency) : null,
              record.closedAt ? t("closedOn", { date: format.date(record.closedAt) }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            editTo={record.deletedAt ? undefined : `/deals/${record.id}/edit`}
            onDelete={record.deletedAt ? undefined : remove}
          />
          {pipeline && !record.deletedAt ? (
            <StageProgress deal={record} pipeline={pipeline} canMove={canWrite} />
          ) : null}
        </div>
      }
    >
      {record.deletedAt ? (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t("deletedNotice")}
            {isAdmin ? (
              <Button type="button" size="sm" variant="outline" onClick={() => void restore()}>
                {t("restore")}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {!record.deletedAt && (
        <RecordFollowUp
          key={record.id}
          entityType="deal"
          entityId={record.id}
          owner={record.owner?.label ?? null}
          canWrite={canWrite}
        />
      )}
      <Tabs
        value={activeTab}
        onValueChange={(next) =>
          void navigate({
            to: "/deals/$id",
            params: { id },
            search: next === "overview" ? {} : { tab: next as Tab },
            replace: true,
          })
        }
      >
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview">{t("overview")}</TabsTrigger>
          <TabsTrigger value="stages">{t("stages")}</TabsTrigger>
          <TabsTrigger value="timeline">{t("timeline")}</TabsTrigger>
          {canReadHistory ? <TabsTrigger value="history">{t("history")}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="overview" className="mt-4">
          <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>{t("details")}</CardTitle>
                </CardHeader>
                <CardContent>
                  {catalog.data ? (
                    <RecordFields entityType="deal" record={editable} fields={detailFields} columns={2} />
                  ) : catalog.isError ? (
                    <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
                  ) : (
                    <LoadingState />
                  )}
                </CardContent>
              </Card>
              <RelatedSections entityType="deal" entityId={record.id} canWrite={canWrite} />
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              <DealContacts deal={record} canWrite={canWrite} />
              {catalog.data ? (
                <PropertiesPanel entityType="deal" record={editable} catalog={catalog.data} />
              ) : null}
              <AttributionLine
                createdBy={record.createdBy}
                createdAt={record.createdAt}
                updatedBy={record.updatedBy}
                updatedAt={record.updatedAt}
              />
            </div>
          </div>
        </TabsContent>
        <TabsContent value="stages" className="mt-4">
          <StageHistory dealId={record.id} />
        </TabsContent>
        <TabsContent value="timeline" className="mt-4">
          <RecordTimeline entityType="deal" entityId={record.id} canWrite={canWrite} />
        </TabsContent>
        {canReadHistory ? (
          <TabsContent value="history" className="mt-4">
            <RecordHistory entityType="deal" entityId={record.id} />
          </TabsContent>
        ) : null}
      </Tabs>
    </RecordDetailLayout>
  );
}

export const dealRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals/$id",
  validateSearch: z.object({ tab: z.enum(TABS).optional().catch(undefined) }),
  component: DealPage,
});
