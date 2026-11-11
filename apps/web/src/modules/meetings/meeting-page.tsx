import { useEffect, useState } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CalendarArrowDown, CalendarX, MapPin, RotateCcw, Send, Video } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import type { Meeting, MeetingInviteResult, MeetingStatus } from "@crm/shared/api/meetings";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Page } from "@/components/layout/page";
import { ErrorState, LoadingState } from "@/components/states";
import { AttributionLine } from "@/components/records/attribution-line";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useFieldCatalog } from "@/components/records/hooks";
import { RecordFields } from "@/components/records/properties-panel";
import { RecordDetailLayout, RecordHeader } from "@/components/records/record-header";
import { RelatedSections } from "@/components/records/related-sections";
import { RichTextEditor, RichTextView } from "@/components/rich-text-editor";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { detailValues } from "@/lib/records";
import { RecordTimeline } from "@/modules/activities/components/record-timeline";
import { RecordHistory } from "@/modules/admin/components/record-history";
import { appRoute } from "@/routes/app";
import { DETAIL_FIELDS, icsUrl, meetingKeys, meetingQuery } from "./api";
import { MeetingLinkEditor } from "./link-editor";
import { MeetingStatusBadge, useMeetingTime } from "./meeting-format";
import { meetingMessages } from "./messages";

const TABS = ["overview", "timeline", "history"] as const;
type Tab = (typeof TABS)[number];

function InviteDialog({
  meeting,
  open,
  onOpenChange,
}: {
  meeting: Meeting;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(meetingMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (open) setMessage("");
  }, [open]);
  const recipients = meeting.participants.filter((participant) => participant.email);
  const skipped = meeting.participants.filter((participant) => !participant.email);

  const send = async () => {
    setPending(true);
    try {
      const result = await api.post<MeetingInviteResult>(`/meetings/${meeting.id}/invite`, {
        message: message.trim() || null,
      });
      toast.success(
        result.queued === 1 ? t("invitationQueued") : t("invitationsQueued", { count: result.queued }),
      );
      void queryClient.invalidateQueries({ queryKey: ["activities"] });
      onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("inviteTitle")}</DialogTitle>
          <DialogDescription>{t("inviteText")}</DialogDescription>
        </DialogHeader>
        {recipients.length ? (
          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t("inviteRecipients")}</span>
            <ul className="text-muted-foreground list-inside list-disc">
              {recipients.map((participant) => (
                <li key={participant.id} className="truncate">
                  {participant.label} &lt;{participant.email}&gt;
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Alert>
            <AlertDescription>{t("inviteNobody")}</AlertDescription>
          </Alert>
        )}
        {skipped.length ? (
          <p className="text-muted-foreground text-sm">
            {t("inviteSkipped", { names: skipped.map((participant) => participant.label).join(", ") })}
          </p>
        ) : null}
        <Field>
          <FieldLabel htmlFor="meeting-invite-message">{t("inviteMessage")}</FieldLabel>
          <Textarea
            id="meeting-invite-message"
            rows={4}
            value={message}
            maxLength={5000}
            aria-describedby="meeting-invite-message-hint"
            onChange={(event) => setMessage(event.target.value)}
          />
          <FieldDescription id="meeting-invite-message-hint">{t("inviteMessageHint")}</FieldDescription>
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {tc("cancel")}
          </Button>
          <Button type="button" disabled={pending || !recipients.length} onClick={() => void send()}>
            {pending ? <Spinner /> : <Send />}
            {t("inviteSend")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NotesCard({ meeting, canWrite }: { meeting: Meeting; canWrite: boolean }) {
  const t = useT(meetingMessages);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(meeting.notes ?? "");
  const [pending, setPending] = useState(false);
  const saved = meeting.notes ?? "";
  useEffect(() => setDraft(meeting.notes ?? ""), [meeting.notes]);
  const changed = draft !== saved && !(draft === "" && saved === "");

  const save = async () => {
    setPending(true);
    try {
      const result = await api.patch<Meeting>(`/meetings/${meeting.id}`, {
        notes: draft || null,
        version: meeting.version,
      });
      queryClient.setQueryData(meetingKeys.detail(meeting.id), result);
      void queryClient.invalidateQueries({ queryKey: meetingKeys.all });
      toast.success(t("notesSaved"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error(t("conflict"));
        void queryClient.invalidateQueries({ queryKey: meetingKeys.detail(meeting.id) });
      } else toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle id="meeting-notes-title">{t("notes")}</CardTitle>
        <CardDescription id="meeting-notes-hint">{t("notesHint")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {canWrite ? (
          <>
            <RichTextEditor
              value={draft}
              onChange={setDraft}
              aria-labelledby="meeting-notes-title"
              aria-describedby="meeting-notes-hint"
              disabled={pending}
            />
            <div className="flex justify-end">
              <Button type="button" size="sm" disabled={!changed || pending} onClick={() => void save()}>
                {pending ? <Spinner /> : null}
                {t("saveNotes")}
              </Button>
            </div>
          </>
        ) : saved ? (
          <RichTextView html={saved} />
        ) : (
          <p className="text-muted-foreground text-sm">{t("noNotes")}</p>
        )}
      </CardContent>
    </Card>
  );
}

function MeetingPage() {
  const t = useT(meetingMessages);
  const { id } = meetingRoute.useParams();
  const { tab = "overview" } = meetingRoute.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const isAdmin = useHasRole("admin");
  const meeting = useQuery(meetingQuery(id));
  const catalog = useFieldCatalog("meeting");
  const formatTime = useMeetingTime();
  const [dialog, setDialog] = useState<"invite" | "cancel" | null>(null);

  if (meeting.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (meeting.isError) {
    return (
      <Page>
        <ErrorState error={meeting.error} onRetry={() => void meeting.refetch()} />
      </Page>
    );
  }

  const record = meeting.data;
  const canWrite = isMember && levelAtLeast(record.access, "write") && !record.deletedAt;
  const values = { ...detailValues(record), dealId: record.deal };
  const editable = { id: record.id, version: record.version, access: record.access, values };
  const detailFields = DETAIL_FIELDS.flatMap(
    (key) => catalog.data?.fields.find((field) => field.key === key) ?? [],
  );
  const activeTab: Tab = tab === "history" && !isAdmin ? "overview" : tab;
  const refresh = () => queryClient.invalidateQueries({ queryKey: meetingKeys.all });

  const setStatus = async (status: MeetingStatus) => {
    try {
      const result = await api.patch<Meeting>(`/meetings/${record.id}`, { status, version: record.version });
      queryClient.setQueryData(meetingKeys.detail(record.id), result);
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ["activities"] });
      toast.success(
        status === "completed"
          ? t("markedCompleted")
          : status === "cancelled"
            ? t("markedCancelled")
            : t("reopened"),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error(t("conflict"));
        void meeting.refetch();
      } else toast.error(errorMessage(error));
      throw error;
    }
  };
  const restore = async () => {
    try {
      await api.post(`/meetings/${record.id}/restore`);
      toast.success(t("restored"));
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async () => {
    try {
      await api.delete(`/meetings/${record.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    queryClient.removeQueries({ queryKey: meetingKeys.detail(record.id) });
    void refresh();
    toast.success(t("deleted", { name: record.title }), {
      action: isAdmin ? { label: t("undo"), onClick: () => void restore() } : undefined,
    });
    await navigate({ to: "/meetings" });
  };

  const when = formatTime(record.startAt, record.endAt);
  const statusActions = canWrite ? (
    record.status === "planned" ? (
      <>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void setStatus("completed").catch(() => undefined)}
        >
          <CalendarCheck />
          {t("complete")}
        </Button>
      </>
    ) : (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void setStatus("planned").catch(() => undefined)}
      >
        <RotateCcw />
        {t("reopen")}
      </Button>
    )
  ) : null;

  return (
    <RecordDetailLayout
      header={
        <RecordHeader
          entityType="meeting"
          id={record.id}
          name={record.title}
          access={record.access}
          back={{ to: "/meetings", label: t("allMeetings") }}
          badges={<MeetingStatusBadge status={record.status} />}
          subtitle={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {when ? <span>{when}</span> : null}
              {record.location ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="size-3.5" aria-hidden />
                  {record.location}
                </span>
              ) : null}
              {record.meetingUrl ? (
                <a
                  href={record.meetingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
                >
                  <Video className="size-3.5" aria-hidden />
                  {t("online")}
                </a>
              ) : null}
            </span>
          }
          actions={
            record.deletedAt ? null : (
              <>
                {statusActions}
                {canWrite && record.status !== "cancelled" ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setDialog("invite")}>
                    <Send />
                    {t("invite")}
                  </Button>
                ) : null}
                {record.startAt ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={icsUrl(record.id)} download title={t("downloadIcsHint")}>
                      <CalendarArrowDown />
                      {t("downloadIcs")}
                    </a>
                  </Button>
                ) : null}
              </>
            )
          }
          menuItems={
            canWrite && record.status === "planned" ? (
              <DropdownMenuItem onSelect={() => setDialog("cancel")}>
                <CalendarX />
                {t("cancelMeeting")}
              </DropdownMenuItem>
            ) : undefined
          }
          editTo={record.deletedAt ? undefined : `/meetings/${record.id}/edit`}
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
      <Tabs
        value={activeTab}
        onValueChange={(next) =>
          void navigate({
            to: "/meetings/$id",
            params: { id },
            search: next === "overview" ? {} : { tab: next as Tab },
            replace: true,
          })
        }
      >
        <TabsList>
          <TabsTrigger value="overview">{t("overview")}</TabsTrigger>
          <TabsTrigger value="timeline">{t("timeline")}</TabsTrigger>
          {isAdmin ? <TabsTrigger value="history">{t("history")}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="overview" className="mt-4">
          <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>{t("details")}</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {catalog.data ? (
                    <RecordFields entityType="meeting" record={editable} fields={detailFields} columns={2} />
                  ) : catalog.isError ? (
                    <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
                  ) : (
                    <LoadingState />
                  )}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-muted-foreground text-xs font-medium">{t("deal")}</span>
                    {record.deal ? (
                      <Link
                        to={`/deals/${record.deal.id}`}
                        className="w-fit text-sm font-medium hover:underline"
                      >
                        {record.deal.label}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground text-sm">{t("noDeal")}</span>
                    )}
                  </div>
                </CardContent>
              </Card>
              {record.description ? (
                <Card>
                  <CardHeader>
                    <CardTitle>{t("descriptionLabel")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <RichTextView html={record.description} />
                  </CardContent>
                </Card>
              ) : null}
              <NotesCard key={record.id} meeting={record} canWrite={canWrite} />
              <RelatedSections entityType="meeting" entityId={record.id} canWrite={canWrite} />
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              <MeetingLinkEditor
                meetingId={record.id}
                version={record.version}
                kind="participants"
                items={record.participants}
                canWrite={canWrite}
              />
              <MeetingLinkEditor
                meetingId={record.id}
                version={record.version}
                kind="organizations"
                items={record.organizations}
                canWrite={canWrite}
              />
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
          <RecordTimeline entityType="meeting" entityId={record.id} canWrite={canWrite} />
        </TabsContent>
        {isAdmin ? (
          <TabsContent value="history" className="mt-4">
            <RecordHistory entityType="meeting" entityId={record.id} />
          </TabsContent>
        ) : null}
      </Tabs>
      <InviteDialog
        meeting={record}
        open={dialog === "invite"}
        onOpenChange={(open) => setDialog(open ? "invite" : null)}
      />
      <ConfirmDialog
        open={dialog === "cancel"}
        onOpenChange={(open) => setDialog(open ? "cancel" : null)}
        title={t("cancelTitle", { name: record.title })}
        description={t("cancelText")}
        confirmLabel={t("cancelMeeting")}
        destructive
        onConfirm={() => setStatus("cancelled")}
      />
    </RecordDetailLayout>
  );
}

export const meetingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/meetings/$id",
  validateSearch: z.object({ tab: z.enum(TABS).optional().catch(undefined) }),
  component: MeetingPage,
});
