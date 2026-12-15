import { RecordFollowUp } from "@/modules/follow-ups/record-follow-up";
import { MergePicker } from "./merge-dialog";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import type { Organization } from "@crm/shared/api/organizations";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@meldgrove/ui/avatar";
import { Badge } from "@meldgrove/ui/badge";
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
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { recordUnavailable, detailValues } from "@/lib/records";
import { RecordTimeline } from "@/modules/activities/components/record-timeline";
import { RecordHistory } from "@/modules/admin/components/record-history";
import { appRoute } from "@/routes/app";
import { DETAIL_FIELDS, organizationKeys, organizationQuery, websiteDomain, websiteHref } from "./api";
import { OrganizationContacts } from "./organization-contacts";
import { OrganizationStructure } from "./organization-structure";
import { organizationMessages } from "./messages";

const TABS = ["overview", "timeline", "history"] as const;
type Tab = (typeof TABS)[number];

/** Up to two initials of an organization's name ("Riverside Garden Club" → "RG"). */
export function organizationInitials(name: string): string {
  return name
    .split(/[\s\-–&/]+/)
    .filter((part) => /^\p{L}|^\p{N}/u.test(part))
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

function OrganizationLogo({ organization }: { organization: Organization }) {
  return (
    <Avatar className="size-12 rounded-lg">
      {organization.logoUrl ? (
        <AvatarImage src={organization.logoUrl} alt="" className="object-contain" />
      ) : null}
      <AvatarFallback className="rounded-lg">{organizationInitials(organization.name) || "?"}</AvatarFallback>
    </Avatar>
  );
}

function WebsiteButton({ website }: { website: string | null }) {
  const t = useT(organizationMessages);
  const href = websiteHref(website);
  const domain = websiteDomain(website);
  if (!href || !domain) return null;
  return (
    <Button asChild variant="outline" size="sm" className="max-w-full">
      <a href={href} target="_blank" rel="noreferrer noopener" aria-label={t("openWebsite", { domain })}>
        <ExternalLink />
        <span className="truncate">{domain}</span>
      </a>
    </Button>
  );
}

function OrganizationPage() {
  const t = useT(organizationMessages);
  const { id } = organizationRoute.useParams();
  const { tab = "overview" } = organizationRoute.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const isAdmin = useHasRole("admin");
  const canReadHistory = useHasRole("superadmin");
  const organization = useQuery(organizationQuery(id));
  const catalog = useFieldCatalog("organization");

  if (organization.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (!organization.data || recordUnavailable(organization.error)) {
    return (
      <Page>
        <ErrorState error={organization.error} onRetry={() => void organization.refetch()} />
      </Page>
    );
  }

  const record = organization.data;
  const canWrite = isMember && levelAtLeast(record.access, "write") && !record.deletedAt;
  const editable = editableRecord(record, detailValues(record));
  const detailFields = DETAIL_FIELDS.flatMap(
    (key) => catalog.data?.fields.find((field) => field.key === key) ?? [],
  );
  const canChangeParent = catalog.data?.fields.find((field) => field.key === "parentId")?.writable ?? false;
  const activeTab: Tab = tab === "history" && !canReadHistory ? "overview" : tab;

  const restore = async () => {
    try {
      await api.post(`/organizations/${record.id}/restore`);
      toast.success(t("restored"));
      await queryClient.invalidateQueries({ queryKey: organizationKeys.all });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async () => {
    try {
      await api.delete(`/organizations/${record.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    queryClient.removeQueries({ queryKey: organizationKeys.detail(record.id) });
    void queryClient.invalidateQueries({ queryKey: organizationKeys.all });
    toast.success(t("deleted", { name: record.name }), {
      action: isAdmin ? { label: t("undo"), onClick: () => void restore() } : undefined,
    });
    await navigate({ to: "/organizations", ignoreBlocker: true });
  };

  const facts = [record.type, record.industry, record.addressCity].filter(Boolean).join(" · ");
  const subtitle =
    facts || record.parent ? (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {facts ? <span>{facts}</span> : null}
        {record.parent ? <PartOf parent={record.parent} /> : null}
      </span>
    ) : undefined;

  return (
    <RecordDetailLayout
      header={
        <RecordHeader
          entityType="organization"
          id={record.id}
          name={record.name}
          access={record.access}
          back={{ to: "/organizations", label: t("allOrganizations") }}
          media={<OrganizationLogo organization={record} />}
          badges={record.deletedAt ? <Badge variant="destructive">{t("deletedBadge")}</Badge> : null}
          subtitle={subtitle}
          actions={<WebsiteButton website={record.website} />}
          editTo={record.deletedAt ? undefined : `/organizations/${record.id}/edit`}
          onDelete={record.deletedAt ? undefined : remove}
        />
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
          entityType="organization"
          entityId={record.id}
          owner={record.owner?.label ?? null}
          canWrite={canWrite}
        />
      )}
      <Tabs
        value={activeTab}
        onValueChange={(next) =>
          void navigate({
            to: "/organizations/$id",
            params: { id },
            search: next === "overview" ? {} : { tab: next as Tab },
            replace: true,
          })
        }
      >
        <TabsList>
          <TabsTrigger value="overview">{t("overview")}</TabsTrigger>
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
                    <RecordFields
                      entityType="organization"
                      record={editable}
                      fields={detailFields}
                      columns={2}
                    />
                  ) : catalog.isError ? (
                    <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
                  ) : (
                    <LoadingState />
                  )}
                </CardContent>
              </Card>
              <OrganizationContacts organizationId={record.id} canWrite={canWrite} />
              <RelatedSections entityType="organization" entityId={record.id} canWrite={canWrite} />
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              {canWrite && record.access === "manage" ? (
                <Card>
                  <CardHeader>
                    <CardTitle>{t("organizationPairs")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <MergePicker record={record} />
                  </CardContent>
                </Card>
              ) : null}
              <OrganizationStructure
                organization={record}
                canWrite={canWrite}
                canChangeParent={canChangeParent}
              />
              {catalog.data ? (
                <PropertiesPanel entityType="organization" record={editable} catalog={catalog.data} />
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
        <TabsContent value="timeline" className="mt-4">
          <RecordTimeline entityType="organization" entityId={record.id} canWrite={canWrite} />
        </TabsContent>
        {canReadHistory ? (
          <TabsContent value="history" className="mt-4">
            <RecordHistory entityType="organization" entityId={record.id} />
          </TabsContent>
        ) : null}
      </Tabs>
    </RecordDetailLayout>
  );
}

function PartOf({ parent }: { parent: NonNullable<Organization["parent"]> }) {
  const t = useT(organizationMessages);
  const [before, after = ""] = t("partOf", { name: "\u0000" }).split("\u0000");
  return (
    <span>
      {before}
      <Link
        to="/organizations/$id"
        params={{ id: parent.id }}
        className="text-foreground underline-offset-4 hover:underline"
      >
        {parent.label}
      </Link>
      {after}
      {parent.deleted ? (
        <Badge variant="outline" className="ml-1">
          {t("deletedBadge")}
        </Badge>
      ) : null}
    </span>
  );
}

export const organizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations/$id",
  validateSearch: z.object({ tab: z.enum(TABS).optional().catch(undefined) }),
  component: OrganizationPage,
});
