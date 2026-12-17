import { RecordFollowUp } from "@/modules/follow-ups/record-follow-up";
import { ContactPrivacy } from "./privacy";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import type { Contact } from "@crm/shared/api/contacts";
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
import { useComposeEmail } from "@/modules/emails/compose";
import { ContactSegments } from "@/modules/segments/contact-segments";
import { Mail } from "lucide-react";
import { appRoute } from "@/routes/app";
import { contactKeys, contactQuery, DETAIL_FIELDS } from "./api";
import { ContactOrganizations } from "./contact-organizations";
import { contactMessages } from "./messages";

const TABS = ["overview", "timeline", "history"] as const;
type Tab = (typeof TABS)[number];

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

export function EmailStatusBadge({ status }: { status: Contact["emailStatus"] }) {
  const t = useT(contactMessages);
  const variant = status === "active" ? "outline" : status === "unsubscribed" ? "secondary" : "destructive";
  return <Badge variant={variant}>{t(`status_${status}`)}</Badge>;
}

function ContactPage() {
  const t = useT(contactMessages);
  const { id } = contactRoute.useParams();
  const { tab = "overview" } = contactRoute.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const isAdmin = useHasRole("admin");
  const canReadHistory = useHasRole("superadmin");
  const contact = useQuery(contactQuery(id));
  const catalog = useFieldCatalog("contact");
  const compose = useComposeEmail();

  if (contact.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (!contact.data || recordUnavailable(contact.error)) {
    return (
      <Page>
        <ErrorState error={contact.error} onRetry={() => void contact.refetch()} />
      </Page>
    );
  }

  const record = contact.data;
  const canWrite = isMember && levelAtLeast(record.access, "write") && !record.deletedAt;
  const editable = editableRecord(record, detailValues(record));
  const detailFields = DETAIL_FIELDS.flatMap(
    (key) => catalog.data?.fields.find((field) => field.key === key) ?? [],
  );
  const activeTab: Tab = tab === "history" && !canReadHistory ? "overview" : tab;

  const restore = async () => {
    try {
      await api.post(`/contacts/${record.id}/restore`);
      toast.success(t("restored"));
      await queryClient.invalidateQueries({ queryKey: contactKeys.all });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async () => {
    try {
      await api.delete(`/contacts/${record.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    queryClient.removeQueries({ queryKey: contactKeys.detail(record.id) });
    void queryClient.invalidateQueries({ queryKey: contactKeys.all });
    toast.success(t("deleted", { name: record.name }), {
      action: isAdmin ? { label: t("undo"), onClick: () => void restore() } : undefined,
    });
    await navigate({ to: "/contacts", ignoreBlocker: true });
  };

  const canEmail = Boolean(record.email) && !record.deletedAt && isMember;

  return (
    <>
      <RecordDetailLayout
        header={
          <RecordHeader
            entityType="contact"
            id={record.id}
            name={record.name}
            access={record.access}
            back={{ to: "/contacts", label: t("allContacts") }}
            media={
              <Avatar className="size-12">
                {record.avatarUrl ? <AvatarImage src={record.avatarUrl} alt="" /> : null}
                <AvatarFallback>{initials(record.name) || "?"}</AvatarFallback>
              </Avatar>
            }
            badges={record.email ? <EmailStatusBadge status={record.emailStatus} /> : null}
            subtitle={[
              record.jobTitle,
              record.organizations.find((link) => link.isPrimary)?.organization.label,
            ]
              .filter(Boolean)
              .join(" · ")}
            actions={
              <>
                {isAdmin ? <ContactPrivacy key={record.id} id={record.id} name={record.name} /> : null}
                {canEmail ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      compose.open({
                        to: [{ contactId: record.id, email: record.email!, name: record.name }],
                      })
                    }
                  >
                    <Mail />
                    {t("sendEmail")}
                  </Button>
                ) : null}
              </>
            }
            editTo={record.deletedAt ? undefined : `/contacts/${record.id}/edit`}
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
            entityType="contact"
            entityId={record.id}
            owner={record.owner?.label ?? null}
            canWrite={canWrite}
          />
        )}
        <Tabs
          value={activeTab}
          onValueChange={(next) =>
            void navigate({
              to: "/contacts/$id",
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
                        entityType="contact"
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
                <RelatedSections entityType="contact" entityId={record.id} canWrite={canWrite} />
              </div>
              <div className="flex min-w-0 flex-col gap-6">
                <ContactOrganizations contact={record} canWrite={canWrite} />
                {!record.deletedAt && (
                  <ContactSegments key={record.id} contactId={record.id} version={record.version} />
                )}
                {catalog.data ? (
                  <PropertiesPanel entityType="contact" record={editable} catalog={catalog.data} />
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
            <RecordTimeline entityType="contact" entityId={record.id} canWrite={canWrite} />
          </TabsContent>
          {canReadHistory ? (
            <TabsContent value="history" className="mt-4">
              <RecordHistory entityType="contact" entityId={record.id} />
            </TabsContent>
          ) : null}
        </Tabs>
      </RecordDetailLayout>
      {compose.dialog}
    </>
  );
}

export const contactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/$id",
  validateSearch: z.object({ tab: z.enum(TABS).optional().catch(undefined) }),
  component: ContactPage,
});
