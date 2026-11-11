import { useState } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { ChevronDown, ClipboardCheck, Copy, CopyPlus } from "lucide-react";
import type { Event, EventStatus } from "@crm/shared/api/events";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Page } from "@/components/layout/page";
import { ErrorState, LoadingState } from "@/components/states";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { RecordDetailLayout, RecordHeader } from "@/components/records/record-header";
import { useHasRole } from "@/hooks/use-me";
import { useLocale, useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { RecordTimeline } from "@/modules/activities/components/record-timeline";
import { RecordHistory } from "@/modules/admin/components/record-history";
import { appRoute } from "@/routes/app";
import { eventKeys, eventQuery } from "./api";
import { EventStatusBadge } from "./badges";
import { eventMessages } from "./messages";
import { useCopyLink } from "./use-copy-link";
import { formatEventWhen } from "./format";
import { OverviewTab } from "./tabs/overview-tab";
import { SessionsTab } from "./tabs/sessions-tab";
import { QuestionsTab } from "./tabs/questions-tab";
import { RegistrationsTab } from "./tabs/registrations-tab";
import { EmailsTab } from "./tabs/emails-tab";
import { ReportTab } from "./tabs/report-tab";

const TABS = [
  "overview",
  "sessions",
  "form",
  "registrations",
  "emails",
  "report",
  "timeline",
  "history",
] as const;
type Tab = (typeof TABS)[number];

const TRANSITIONS: Record<EventStatus, { path: string; to: EventStatus }[]> = {
  draft: [
    { path: "publish", to: "published" },
    { path: "cancel", to: "cancelled" },
  ],
  published: [
    { path: "complete", to: "completed" },
    { path: "unpublish", to: "draft" },
    { path: "cancel", to: "cancelled" },
  ],
  cancelled: [
    { path: "publish", to: "published" },
    { path: "unpublish", to: "draft" },
  ],
  completed: [
    { path: "publish", to: "published" },
    { path: "unpublish", to: "draft" },
  ],
};

const ACTION_LABELS = {
  publish: "publish",
  unpublish: "unpublish",
  cancel: "cancelEvent",
  complete: "complete",
} as const;
const DONE_LABELS = {
  published: "published",
  draft: "unpublished",
  cancelled: "cancelledEvent",
  completed: "completed",
} as const;

function StatusMenu({ event }: { event: Event }) {
  const t = useT(eventMessages);
  const queryClient = useQueryClient();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const run = async (path: string, to: EventStatus) => {
    try {
      await api.post(`/events/${event.id}/${path}`, { version: event.version });
      toast.success(t(DONE_LABELS[to]));
      await queryClient.invalidateQueries({ queryKey: eventKeys.all });
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm">
            {t("statusActions")}
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {TRANSITIONS[event.status].map((transition) => (
            <DropdownMenuItem
              key={transition.path}
              variant={transition.path === "cancel" ? "destructive" : "default"}
              onSelect={() =>
                transition.path === "cancel"
                  ? setConfirmCancel(true)
                  : void run(transition.path, transition.to).catch(() => undefined)
              }
            >
              {t(ACTION_LABELS[transition.path as keyof typeof ACTION_LABELS])}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title={t("cancelEventTitle", { name: event.title })}
        description={t("cancelEventText")}
        confirmLabel={t("cancelEvent")}
        destructive
        onConfirm={() => run("cancel", "cancelled")}
      />
    </>
  );
}

function EventPage() {
  const t = useT(eventMessages);
  const { id } = eventRoute.useParams();
  const { tab = "overview" } = eventRoute.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const isAdmin = useHasRole("admin");
  const copy = useCopyLink();
  const locale = useLocale();
  const query = useQuery(eventQuery(id));

  if (query.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (query.isError) {
    return (
      <Page>
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </Page>
    );
  }
  const event = query.data;
  const canWrite = isMember && levelAtLeast(event.access, "write") && !event.deletedAt;
  const activeTab: Tab = tab === "history" && !isAdmin ? "overview" : tab;

  const restore = async () => {
    try {
      await api.post(`/events/${event.id}/restore`);
      toast.success(t("restored"));
      await queryClient.invalidateQueries({ queryKey: eventKeys.all });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async () => {
    try {
      await api.delete(`/events/${event.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    // Refresh the lists, but not this event's own queries: the page stays open until the
    // navigation below, and only administrators can still read a deleted event (others get 404).
    void queryClient.invalidateQueries({
      queryKey: eventKeys.all,
      predicate: (query) => !query.queryKey.includes(event.id),
    });
    toast.success(t("deleted", { name: event.title }), {
      action: isAdmin ? { label: t("undo"), onClick: () => void restore() } : undefined,
    });
    await navigate({ to: "/events" });
  };
  const clone = async () => {
    try {
      const copied = await api.post<Event>(`/events/${event.id}/clone`, {});
      toast.success(t("cloned"));
      void queryClient.invalidateQueries({ queryKey: eventKeys.all });
      await navigate({ to: "/events/$id", params: { id: copied.id } });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <RecordDetailLayout
      header={
        <RecordHeader
          entityType="event"
          id={event.id}
          name={event.title}
          access={event.access}
          back={{ to: "/events", label: t("allEvents") }}
          badges={<EventStatusBadge status={event.status} />}
          subtitle={[formatEventWhen(event, locale), event.locationName].filter(Boolean).join(" · ")}
          actions={
            <>
              {canWrite ? <StatusMenu event={event} /> : null}
              <Button asChild variant="outline" size="sm">
                <Link to="/events/$id/check-in" params={{ id: event.id }}>
                  <ClipboardCheck />
                  {t("checkInPage")}
                </Link>
              </Button>
            </>
          }
          editTo={event.deletedAt ? undefined : `/events/${event.id}/edit`}
          onDelete={event.deletedAt ? undefined : remove}
          menuItems={
            <>
              <DropdownMenuItem onSelect={() => void copy(event.publicUrl)}>
                <Copy />
                {t("copyLink")}
              </DropdownMenuItem>
              {isMember ? (
                <DropdownMenuItem onSelect={() => void clone()}>
                  <CopyPlus />
                  {t("clone")}
                </DropdownMenuItem>
              ) : null}
            </>
          }
        />
      }
    >
      {event.deletedAt ? (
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
      <Tabs
        value={activeTab}
        onValueChange={(next) =>
          void navigate({
            to: "/events/$id",
            params: { id },
            search: next === "overview" ? {} : { tab: next as Tab },
            replace: true,
          })
        }
      >
        <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
          <TabsList>
            <TabsTrigger value="overview">{t("overview")}</TabsTrigger>
            <TabsTrigger value="sessions">{t("sessions")}</TabsTrigger>
            <TabsTrigger value="form">{t("form")}</TabsTrigger>
            <TabsTrigger value="registrations">{t("registrations")}</TabsTrigger>
            <TabsTrigger value="emails">{t("emails")}</TabsTrigger>
            <TabsTrigger value="report">{t("report")}</TabsTrigger>
            <TabsTrigger value="timeline">{t("timeline")}</TabsTrigger>
            {isAdmin ? <TabsTrigger value="history">{t("history")}</TabsTrigger> : null}
          </TabsList>
        </div>
        <TabsContent value="overview" className="mt-4">
          <OverviewTab event={event} />
        </TabsContent>
        <TabsContent value="sessions" className="mt-4">
          <SessionsTab event={event} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="form" className="mt-4">
          <QuestionsTab event={event} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="registrations" className="mt-4">
          <RegistrationsTab event={event} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="emails" className="mt-4">
          <EmailsTab event={event} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="report" className="mt-4">
          <ReportTab event={event} />
        </TabsContent>
        <TabsContent value="timeline" className="mt-4">
          <RecordTimeline entityType="event" entityId={event.id} canWrite={canWrite} />
        </TabsContent>
        {isAdmin ? (
          <TabsContent value="history" className="mt-4">
            <RecordHistory entityType="event" entityId={event.id} />
          </TabsContent>
        ) : null}
      </Tabs>
    </RecordDetailLayout>
  );
}

export const eventRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events/$id",
  validateSearch: z.object({ tab: z.enum(TABS).optional().catch(undefined) }),
  component: EventPage,
});
