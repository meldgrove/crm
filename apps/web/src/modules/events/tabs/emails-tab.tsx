import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Ban, ExternalLink, Mail, Pencil, Plus, Trash2 } from "lucide-react";
import {
  AUDIENCE_STATUSES,
  EMAIL_SCHEDULE_KINDS,
  type AudienceStatus,
  type EmailSchedule,
  type EmailScheduleKind,
  type Event,
} from "@crm/shared/api/events";
import type { EmailTemplate } from "@crm/shared/api/email-templates";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent } from "@meldgrove/ui/card";
import { Checkbox } from "@meldgrove/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { RichTextEditor } from "@/components/rich-text-editor";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { RecordPicker } from "@/components/records/pickers";
import { useHasRole } from "@/hooks/use-me";
import { useLocale, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { useTemplates } from "@/modules/emails/api";
import { emailsQuery, useInvalidateEvents } from "../api";
import { ToneBadge } from "../badges";
import { formatInZone } from "../format";
import { eventMessages } from "../messages";
import { fromZonedInput, toZonedInput, ZonedDateTimeField } from "../zoned-time";
import { useEventMergeFields } from "./registrations-tab";

const STATUS_TONES = {
  pending: "blue",
  processing: "amber",
  prepared: "green",
  cancelled: "gray",
  failed: "red",
} as const;

const NO_TEMPLATE = "none";

function ScheduleDialog({
  event,
  schedule,
  onClose,
}: {
  event: Event;
  schedule: EmailSchedule | null;
  onClose: () => void;
}) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const invalidate = useInvalidateEvents();
  const mergeFields = useEventMergeFields();
  const templates = useTemplates({ pageSize: 200 });
  // An email to a segment is a mailing: only people who send mailings (managers) choose one.
  const canEmailSegment = useHasRole("manager");
  const [kind, setKind] = useState<EmailScheduleKind>(schedule?.kind ?? "reminder");
  const [audience, setAudience] = useState<"statuses" | "segment">(
    schedule?.segment ? "segment" : "statuses",
  );
  const [statuses, setStatuses] = useState<AudienceStatus[]>(
    schedule?.statuses.length ? schedule.statuses : ["registered"],
  );
  const [segment, setSegment] = useState<Ref | null>(schedule?.segment ?? null);
  const [templateId, setTemplateId] = useState<string>(schedule?.template?.id ?? NO_TEMPLATE);
  const [subject, setSubject] = useState(schedule?.subject ?? "");
  const [body, setBody] = useState(schedule?.bodyHtml ?? "");
  const [sendAt, setSendAt] = useState(toZonedInput(schedule?.scheduledAt, event.timeZone));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      schedule
        ? api.patch(`/event-emails/${schedule.id}`, input)
        : api.post(`/events/${event.id}/emails`, input),
    onSuccess: async () => {
      toast.success(t("emailSaved"));
      await invalidate();
      onClose();
    },
    onError: (failure) => {
      if (failure instanceof ApiError && failure.fields) {
        setErrors(
          Object.fromEntries(Object.entries(failure.fields).map(([key, list]) => [key, list.join(" ")])),
        );
      }
      toast.error(errorMessage(failure));
    },
  });

  const chooseTemplate = (id: string) => {
    setTemplateId(id);
    const template = templates.data?.items.find((item: EmailTemplate) => item.id === id);
    if (template) {
      if (!subject.trim()) setSubject(template.subject);
      if (!body.replace(/<[^>]*>/g, "").trim()) setBody(template.bodyHtml);
    }
  };

  const submit = (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    const local: Record<string, string> = {};
    const when = fromZonedInput(sendAt, event.timeZone, true);
    if ("error" in when)
      local.scheduledAt =
        when.error === "missing" ? t("timeMissing") : t("timeSkipped", { zone: event.timeZone });
    if (audience === "statuses" && statuses.length === 0) local.statuses = t("chooseAudience");
    if (audience === "segment" && !segment) local.segmentId = t("chooseAudience");
    if (!subject.trim()) local.subject = t("subject");
    setErrors(local);
    if (Object.keys(local).length || "error" in when) return;
    save.mutate({
      kind,
      ...(audience === "statuses" ? { statuses, segmentId: null } : { segmentId: segment!.id, statuses: [] }),
      templateId: templateId === NO_TEMPLATE ? null : templateId,
      subject: subject.trim(),
      bodyHtml: body,
      scheduledAt: when.iso,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{schedule ? t("editEmail") : t("scheduleEmail")}</DialogTitle>
            <DialogDescription>{t("audienceRule")}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="email-kind">{t("kind")}</FieldLabel>
              <Select value={kind} onValueChange={(value) => setKind(value as EmailScheduleKind)}>
                <SelectTrigger id="email-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EMAIL_SCHEDULE_KINDS.map((item) => (
                    <SelectItem key={item} value={item}>
                      {t(`kind_${item}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <ZonedDateTimeField
              id="email-scheduledAt"
              label={t("scheduledAt")}
              value={sendAt}
              timeZone={event.timeZone}
              required
              error={errors.scheduledAt}
              onChange={setSendAt}
            />
            <FieldSet className="gap-3 sm:col-span-2">
              <FieldLegend variant="label">{t("audience")}</FieldLegend>
              <RadioGroup
                value={audience}
                onValueChange={(value) => setAudience(value as "statuses" | "segment")}
              >
                <Field orientation="horizontal">
                  <RadioGroupItem id="audience-statuses" value="statuses" />
                  <FieldLabel htmlFor="audience-statuses">{t("audienceStatuses")}</FieldLabel>
                </Field>
                {audience === "statuses" ? (
                  <div
                    className="ml-6 flex flex-wrap gap-x-4 gap-y-2"
                    role="group"
                    aria-label={t("audienceStatuses")}
                  >
                    {AUDIENCE_STATUSES.map((status) => (
                      <Field key={status} orientation="horizontal" className="w-auto">
                        <Checkbox
                          id={`audience-${status}`}
                          checked={statuses.includes(status)}
                          onCheckedChange={(checked) =>
                            setStatuses((current) =>
                              checked === true
                                ? [...current, status]
                                : current.filter((item) => item !== status),
                            )
                          }
                        />
                        <FieldLabel htmlFor={`audience-${status}`}>{t(`reg_${status}`)}</FieldLabel>
                      </Field>
                    ))}
                  </div>
                ) : null}
                {canEmailSegment ? (
                  <Field orientation="horizontal">
                    <RadioGroupItem id="audience-segment" value="segment" />
                    <FieldLabel htmlFor="audience-segment">{t("audienceSegment")}</FieldLabel>
                  </Field>
                ) : null}
                {canEmailSegment && audience === "segment" ? (
                  <div className="ml-6">
                    <RecordPicker
                      id="email-segment"
                      aria-label={t("segment")}
                      entityType="segment"
                      value={segment}
                      onChange={setSegment}
                    />
                  </div>
                ) : null}
              </RadioGroup>
              {errors.statuses || errors.segmentId ? (
                <FieldError>{errors.statuses ?? errors.segmentId}</FieldError>
              ) : null}
            </FieldSet>
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor="email-template">{t("template")}</FieldLabel>
              <Select value={templateId} onValueChange={chooseTemplate}>
                <SelectTrigger id="email-template" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TEMPLATE}>{t("noTemplate")}</SelectItem>
                  {(templates.data?.items ?? []).map((template) => (
                    <SelectItem key={template.id} value={template.id}>
                      {template.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field className="sm:col-span-2" data-invalid={!!errors.subject}>
              <FieldLabel htmlFor="email-subject">
                {t("subject")}
                <span aria-hidden> *</span>
              </FieldLabel>
              <Input
                id="email-subject"
                value={subject}
                required
                onChange={(change) => setSubject(change.target.value)}
              />
              {errors.subject ? <FieldError>{errors.subject}</FieldError> : null}
            </Field>
            <Field className="sm:col-span-2" data-invalid={!!errors.bodyHtml}>
              <FieldLabel id="email-body-label">{t("body")}</FieldLabel>
              <RichTextEditor
                id="email-body"
                aria-labelledby="email-body-label"
                value={body}
                onChange={setBody}
                mergeFields={mergeFields}
                invalid={!!errors.bodyHtml}
              />
              {errors.bodyHtml ? <FieldError>{errors.bodyHtml}</FieldError> : null}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EmailsTab({ event, canWrite }: { event: Event; canWrite: boolean }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const locale = useLocale();
  const invalidate = useInvalidateEvents();
  const canEmailSegment = useHasRole("manager");
  const schedules = useQuery(emailsQuery(event.id));
  const [editing, setEditing] = useState<EmailSchedule | "new" | null>(null);
  const [removing, setRemoving] = useState<EmailSchedule | null>(null);
  const cancel = useMutation({
    mutationFn: (schedule: EmailSchedule) => api.post(`/event-emails/${schedule.id}/cancel`),
    onSuccess: async () => {
      toast.success(t("emailCancelled"));
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="flex flex-col gap-4">
      {canWrite ? (
        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={() => setEditing("new")}>
            <Plus />
            {t("scheduleEmail")}
          </Button>
        </div>
      ) : null}
      {schedules.isPending ? (
        <LoadingState />
      ) : schedules.isError ? (
        <ErrorState error={schedules.error} onRetry={() => void schedules.refetch()} />
      ) : schedules.data.length === 0 ? (
        <EmptyState icon={<Mail />} title={t("noEmails")} description={t("noEmailsText")} />
      ) : (
        <ul className="flex flex-col gap-3">
          {schedules.data.map((schedule) => {
            const editable = canWrite && (schedule.status === "pending" || schedule.status === "failed");
            return (
              <li key={schedule.id}>
                <Card>
                  <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <ToneBadge tone={STATUS_TONES[schedule.status]}>
                          {t(`schedule_${schedule.status}`)}
                        </ToneBadge>
                        <span className="text-muted-foreground text-xs">{t(`kind_${schedule.kind}`)}</span>
                      </div>
                      <p className="font-medium break-words">{schedule.subject}</p>
                      <p className="text-muted-foreground text-sm">
                        {formatInZone(schedule.scheduledAt, event.timeZone, locale)} ({event.timeZone}) ·{" "}
                        {schedule.segment
                          ? `${t("segment")}: ${schedule.segment.label}`
                          : schedule.statuses.map((status) => t(`reg_${status}`)).join(", ")}
                      </p>
                      {schedule.invitationId && schedule.status === "pending" ? (
                        <p className="text-muted-foreground text-sm">{t("waitingForInvitation")}</p>
                      ) : null}
                      {schedule.lastError && schedule.status !== "prepared" ? (
                        <p className="text-destructive text-sm" role="status">
                          {schedule.lastError}
                        </p>
                      ) : null}
                      {schedule.mailingId ? (
                        <Link
                          to="/mailings/$id"
                          params={{ id: schedule.mailingId }}
                          className="text-primary inline-flex items-center gap-1 text-sm underline-offset-2 hover:underline"
                        >
                          <ExternalLink className="size-3.5" />
                          {t("viewMailing")}
                        </Link>
                      ) : null}
                    </div>
                    {canWrite ? (
                      <div className="flex shrink-0 flex-wrap gap-1">
                        {editable ? (
                          <>
                            {!schedule.segment || canEmailSegment ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => setEditing(schedule)}
                              >
                                <Pencil />
                                {tc("edit")}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => cancel.mutate(schedule)}
                            >
                              <Ban />
                              {t("cancelEmail")}
                            </Button>
                          </>
                        ) : null}
                        {schedule.status !== "processing" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${tc("delete")}: ${schedule.subject}`}
                            onClick={() => setRemoving(schedule)}
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      {editing ? (
        <ScheduleDialog
          key={editing === "new" ? "new" : editing.id}
          event={event}
          schedule={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("deleteEmailTitle")}
        description={t("deleteEmailText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          try {
            await api.delete(`/event-emails/${removing!.id}`);
            toast.success(t("emailDeleted"));
            await invalidate();
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
    </div>
  );
}
