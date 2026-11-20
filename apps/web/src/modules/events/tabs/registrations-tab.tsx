import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Download,
  MailPlus,
  MoreHorizontal,
  Search,
  ShieldAlert,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  isOpenInvitation,
  REGISTRATION_STATUSES,
  STAFF_REGISTRATION_STATUSES,
  type Event,
  type Invitation,
  type Registration,
  type RegistrationStatus,
  type StaffRegistrationStatus,
} from "@crm/shared/api/events";
import { MERGE_FIELDS } from "@crm/shared/api/email-merge";
import { EVENT_MERGE_FIELDS } from "@crm/shared/api/events";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Checkbox } from "@meldgrove/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Progress } from "@meldgrove/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@meldgrove/ui/tooltip";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { RichTextEditor, type MergeFieldOption } from "@/components/rich-text-editor";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { useDebounced } from "@/components/records/hooks";
import { RecordPicker } from "@/components/records/pickers";
import { ListPagination } from "@/components/records/record-list-page";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useLocale, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { downloadRegistrations, invitationsQuery, registrationsQuery, useInvalidateEvents } from "../api";
import { RegistrationStatusBadge, ToneBadge } from "../badges";
import { eventMessages } from "../messages";
import { useRegistrationActions } from "../registration-actions";
import { fromZonedInput, ZonedDateTimeField } from "../zoned-time";

/** Merge fields offered in event emails: the usual ones and `event.*`, `registration.*`. */
export function useEventMergeFields(): MergeFieldOption[] {
  const locale = useLocale();
  return [...MERGE_FIELDS, ...EVENT_MERGE_FIELDS].map((field) => ({
    key: field.key,
    label: field.label[locale],
    group: field.key.split(".")[0],
  }));
}

function AddRegistrationDialog({ event, onClose }: { event: Event; onClose: () => void }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const invalidate = useInvalidateEvents();
  const [contact, setContact] = useState<Ref | null>(null);
  const [status, setStatus] = useState<StaffRegistrationStatus>("registered");
  const [notify, setNotify] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () =>
      api.post<Registration>(`/events/${event.id}/registrations`, { contactId: contact!.id, status, notify }),
    onSuccess: async (registration) => {
      toast.success(`${t("registrationAdded")}: ${t(`reg_${registration.status}`)}`);
      await invalidate();
      onClose();
    },
    onError: (failure) => {
      setError(
        failure instanceof ApiError && failure.fields?.contactId
          ? failure.fields.contactId.join(" ")
          : errorMessage(failure),
      );
    },
  });
  const submit = (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!contact) {
      setError(t("contact"));
      return;
    }
    add.mutate();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("addRegistration")}</DialogTitle>
          </DialogHeader>
          <FieldGroup className="gap-4">
            <Field data-invalid={!!error}>
              <FieldLabel htmlFor="registration-contact">{t("contact")}</FieldLabel>
              <RecordPicker
                id="registration-contact"
                entityType="contact"
                value={contact}
                onChange={setContact}
              />
              {error ? <FieldError>{error}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="registration-status">{t("status")}</FieldLabel>
              <Select value={status} onValueChange={(value) => setStatus(value as StaffRegistrationStatus)}>
                <SelectTrigger id="registration-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STAFF_REGISTRATION_STATUSES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {t(`reg_${item}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field orientation="horizontal">
              <Checkbox
                id="registration-notify"
                checked={notify}
                onCheckedChange={(checked) => setNotify(checked === true)}
              />
              <FieldLabel htmlFor="registration-notify">{t("notify")}</FieldLabel>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={add.isPending}>
              {add.isPending ? <Spinner /> : null}
              {tc("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function InviteDialog({ event, onClose }: { event: Event; onClose: () => void }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const invalidate = useInvalidateEvents();
  const mergeFields = useEventMergeFields();
  // The invitation email goes to the segment: only people who send mailings (managers) add it.
  const canEmailSegment = useHasRole("manager");
  const [segment, setSegment] = useState<Ref | null>(null);
  const [sendEmail, setSendEmail] = useState(canEmailSegment);
  const [subject, setSubject] = useState(t("defaultInvitationSubject"));
  const [body, setBody] = useState(t("defaultInvitationBody"));
  const [sendAt, setSendAt] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const invite = useMutation({
    mutationFn: (input: Record<string, unknown>) => api.post<Invitation>(`/events/${event.id}/invite`, input),
    onSuccess: async () => {
      toast.success(t("invitationStarted"));
      await invalidate();
      onClose();
    },
    onError: (failure) => {
      if (failure instanceof ApiError && failure.fields) {
        setErrors(
          Object.fromEntries(
            Object.entries(failure.fields).map(([key, list]) => [
              key.replace(/^email\./, ""),
              list.join(" "),
            ]),
          ),
        );
      }
      toast.error(errorMessage(failure));
    },
  });
  const submit = (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    const local: Record<string, string> = {};
    if (!segment) local.segmentId = t("segment");
    const when = fromZonedInput(sendAt, event.timeZone);
    if ("error" in when) local.scheduledAt = t("timeSkipped", { zone: event.timeZone });
    setErrors(local);
    if (Object.keys(local).length || "error" in when) return;
    invite.mutate({
      segmentId: segment!.id,
      ...(sendEmail
        ? { email: { subject, bodyHtml: body, ...(when.iso ? { scheduledAt: when.iso } : {}) } }
        : {}),
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("inviteTitle")}</DialogTitle>
            <DialogDescription>{t("inviteText")}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="gap-4">
            <Field data-invalid={!!errors.segmentId}>
              <FieldLabel htmlFor="invite-segment">{t("segment")}</FieldLabel>
              <RecordPicker id="invite-segment" entityType="segment" value={segment} onChange={setSegment} />
              {errors.segmentId ? <FieldError>{errors.segmentId}</FieldError> : null}
            </Field>
            {canEmailSegment ? (
              <Field orientation="horizontal">
                <Checkbox
                  id="invite-email"
                  checked={sendEmail}
                  onCheckedChange={(checked) => setSendEmail(checked === true)}
                />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="invite-email">{t("sendInvitation")}</FieldLabel>
                  <p className="text-muted-foreground text-sm">{t("sendInvitationHint")}</p>
                </div>
              </Field>
            ) : null}
            {sendEmail ? (
              <>
                <Field data-invalid={!!errors.subject}>
                  <FieldLabel htmlFor="invite-subject">{t("subject")}</FieldLabel>
                  <Input
                    id="invite-subject"
                    value={subject}
                    onChange={(change) => setSubject(change.target.value)}
                  />
                  {errors.subject ? <FieldError>{errors.subject}</FieldError> : null}
                </Field>
                <Field data-invalid={!!errors.bodyHtml}>
                  <FieldLabel id="invite-body-label">{t("body")}</FieldLabel>
                  <RichTextEditor
                    id="invite-body"
                    aria-labelledby="invite-body-label"
                    value={body}
                    onChange={setBody}
                    mergeFields={mergeFields}
                    invalid={!!errors.bodyHtml}
                  />
                  {errors.bodyHtml ? <FieldError>{errors.bodyHtml}</FieldError> : null}
                </Field>
                <ZonedDateTimeField
                  id="invite-sendAt"
                  label={t("sendAt")}
                  value={sendAt}
                  timeZone={event.timeZone}
                  error={errors.scheduledAt}
                  onChange={setSendAt}
                />
              </>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={invite.isPending}>
              {invite.isPending ? <Spinner /> : <MailPlus />}
              {t("invite")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function InvitationRuns({ event }: { event: Event }) {
  const t = useT(eventMessages);
  const format = useFormatter();
  const runs = useQuery(invitationsQuery(event.id));
  if (!runs.data?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("invitationRuns")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-3">
          {runs.data.slice(0, 5).map((run) => {
            const done = run.invitedCount + run.skippedCount;
            const active = run.status === "pending" || run.status === "running";
            return (
              <li key={run.id} className="flex flex-col gap-1.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{run.segment?.label ?? "—"}</span>
                  <ToneBadge
                    tone={
                      run.status === "done"
                        ? "green"
                        : run.status === "failed"
                          ? "red"
                          : active
                            ? "blue"
                            : "gray"
                    }
                  >
                    {t(`invitation_${run.status}`)}
                  </ToneBadge>
                </div>
                {active ? (
                  <>
                    <Progress
                      value={run.total ? (done / run.total) * 100 : 0}
                      aria-label={t("invitationProgress", { done, total: run.total })}
                    />
                    <span className="text-muted-foreground" aria-live="polite">
                      {t("invitationProgress", { done, total: run.total })}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    {run.status === "failed" && run.lastError
                      ? run.lastError
                      : t("invitationResult", { invited: run.invitedCount, skipped: run.skippedCount })}
                    {" · "}
                    {format.dateTime(run.createdAt)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function RowActions({ registration, onDelete }: { registration: Registration; onDelete: () => void }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const actions = useRegistrationActions();
  const name = registration.contact.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("actionsFor", { name })}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {registration.status === "attended" ? (
          <DropdownMenuItem onSelect={() => actions.undoCheckIn.mutate(registration)}>
            {t("undoCheckIn")}
          </DropdownMenuItem>
        ) : registration.status !== "cancelled" ? (
          <DropdownMenuItem onSelect={() => actions.checkIn.mutate(registration)}>
            {t("checkIn")}
          </DropdownMenuItem>
        ) : null}
        {isOpenInvitation(registration) ? (
          <>
            <DropdownMenuItem
              onSelect={() => actions.update.mutate({ registration, patch: { rsvp: "accepted" } })}
            >
              {t("acceptInvitation")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => actions.update.mutate({ registration, patch: { rsvp: "declined" } })}
            >
              {t("declineInvitation")}
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("setStatus")}</DropdownMenuLabel>
        {STAFF_REGISTRATION_STATUSES.filter((status) => status !== registration.status).map((status) => (
          <DropdownMenuItem
            key={status}
            onSelect={() => actions.update.mutate({ registration, patch: { status } })}
          >
            {t(`reg_${status}`)}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 />
          {tc("delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ALL = "all";
const INVITED = "invited";

export function RegistrationsTab({ event, canWrite }: { event: Event; canWrite: boolean }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const format = useFormatter();
  const isMember = useHasRole("member");
  const actions = useRegistrationActions();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>(ALL);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [dialog, setDialog] = useState<"add" | "invite" | null>(null);
  const [removing, setRemoving] = useState<Registration | null>(null);
  const search = useDebounced(q.trim());
  const query = {
    page,
    pageSize,
    ...(search ? { q: search } : {}),
    ...(status === INVITED
      ? { invited: "true" as const }
      : status !== ALL
        ? { status: status as RegistrationStatus }
        : {}),
  };
  const list = useQuery(registrationsQuery(event.id, query));
  const exportCsv = async () => {
    try {
      await downloadRegistrations(event.id, {
        ...(search ? { q: search } : {}),
        ...(status === INVITED
          ? { invited: "true" }
          : status !== ALL
            ? { status: status as RegistrationStatus }
            : {}),
      });
      toast.success(t("exported"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const counts = list.data?.counts;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative sm:w-72">
            <Search
              className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-4"
              aria-hidden
            />
            <Input
              type="search"
              className="pl-8"
              value={q}
              placeholder={t("searchRegistrations")}
              aria-label={t("searchRegistrations")}
              onChange={(change) => {
                setQ(change.target.value);
                setPage(1);
              }}
            />
          </div>
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          >
            <SelectTrigger className="w-full sm:w-52" aria-label={t("statusFilter")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("allStatuses")}</SelectItem>
              {REGISTRATION_STATUSES.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(`reg_${item}`)}
                  {counts ? ` (${counts[item]})` : ""}
                </SelectItem>
              ))}
              <SelectItem value={INVITED}>
                {t("reg_invited")}
                {counts ? ` (${counts.invited})` : ""}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap gap-2">
          {canWrite ? (
            <>
              <Button type="button" size="sm" onClick={() => setDialog("add")}>
                <UserPlus />
                {t("addRegistration")}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setDialog("invite")}>
                <MailPlus />
                {t("invite")}
              </Button>
            </>
          ) : null}
          {isMember ? (
            <Button type="button" size="sm" variant="outline" onClick={() => void exportCsv()}>
              <Download />
              {t("exportCsv")}
            </Button>
          ) : null}
        </div>
      </div>
      {list.data ? (
        <p className="text-muted-foreground text-sm">
          {list.data.capacity !== null
            ? t("countsSummaryCapacity", { taken: list.data.placesTaken, capacity: list.data.capacity })
            : t("countsSummary", { taken: list.data.placesTaken })}
          {" · "}
          {t("onlyReadable")}
        </p>
      ) : null}
      <InvitationRuns event={event} />
      {list.isPending ? (
        <LoadingState />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState
          icon={<Users />}
          title={search || status !== ALL ? t("noMatches") : t("noRegistrations")}
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("contact")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead>{t("rsvp")}</TableHead>
                  <TableHead>{t("registeredAt")}</TableHead>
                  {canWrite ? <TableHead className="w-12" /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data.items.map((registration) => (
                  <TableRow key={registration.id}>
                    <TableCell className="min-w-48">
                      <div className="flex flex-col">
                        <span className="flex items-center gap-1.5 font-medium">
                          <Link
                            to="/contacts/$id"
                            params={{ id: registration.contact.id }}
                            className="hover:underline"
                          >
                            {registration.contact.label}
                          </Link>
                          {registration.unverifiedMatch ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <ShieldAlert
                                  className="size-4 text-amber-600"
                                  aria-label={t("unverified")}
                                  role="img"
                                />
                              </TooltipTrigger>
                              <TooltipContent>{t("unverifiedHint")}</TooltipContent>
                            </Tooltip>
                          ) : null}
                        </span>
                        {registration.contact.email ? (
                          <span className="text-muted-foreground text-xs">{registration.contact.email}</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <RegistrationStatusBadge registration={registration} />
                        {registration.waitlistPosition ? (
                          <span className="text-muted-foreground text-xs">
                            {t("waitlistPosition", { position: registration.waitlistPosition })}
                          </span>
                        ) : null}
                        {registration.checkedInAt ? (
                          <span className="text-muted-foreground text-xs">
                            {format.time(registration.checkedInAt)}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      {registration.invitedAt || registration.rsvp
                        ? t(`rsvp_${registration.rsvp ?? "none"}`)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">
                      {format.dateTime(registration.registeredAt)}
                    </TableCell>
                    {canWrite ? (
                      <TableCell>
                        <RowActions registration={registration} onDelete={() => setRemoving(registration)} />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ListPagination
            page={page}
            pageSize={pageSize}
            total={list.data.total}
            onPage={setPage}
            onPageSize={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </>
      )}
      {dialog === "add" ? <AddRegistrationDialog event={event} onClose={() => setDialog(null)} /> : null}
      {dialog === "invite" ? <InviteDialog event={event} onClose={() => setDialog(null)} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("deleteRegistrationTitle", { name: removing?.contact.label ?? "" })}
        description={t("deleteRegistrationText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={() => actions.remove(removing!)}
      />
    </div>
  );
}
