import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import type { Meeting } from "@crm/shared/api/meetings";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Spinner } from "@meldgrove/ui/spinner";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { DateTimeInput } from "@/components/records/field-input";
import { useFieldCatalog, useRecordLabels } from "@/components/records/hooks";
import { RecordMultiPicker, RecordPicker, TeamPicker, UserPicker } from "@/components/records/pickers";
import { RichTextEditor } from "@/components/rich-text-editor";
import { useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { isEmptyValue, sameValue, type Ref } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { meetingKeys, meetingQuery } from "./api";
import { meetingMessages } from "./messages";

const HOUR = 60 * 60 * 1000;

export type MeetingFormValues = {
  title: string;
  /** ISO instants; "" while the typed time does not exist in the person's time zone. */
  startAt: string | null;
  endAt: string | null;
  location: string;
  meetingUrl: string;
  description: string;
  deal: Ref | null;
  owner: Ref | null;
  team: Ref | null;
  contactIds: string[];
  organizationIds: string[];
};

/** The start of the next full hour. */
function nextHour(now = Date.now()): string {
  return new Date(Math.ceil((now + 1) / HOUR) * HOUR).toISOString();
}

export function meetingFormValues(
  meeting?: Meeting,
  prefill: { contactId?: string; organizationId?: string } = {},
): MeetingFormValues {
  if (meeting) {
    return {
      title: meeting.title,
      startAt: meeting.startAt,
      endAt: meeting.endAt,
      location: meeting.location ?? "",
      meetingUrl: meeting.meetingUrl ?? "",
      description: meeting.description ?? "",
      deal: meeting.deal,
      owner: meeting.owner,
      team: meeting.team,
      contactIds: meeting.participants.map((participant) => participant.id),
      organizationIds: meeting.organizations.map((organization) => organization.id),
    };
  }
  const start = nextHour();
  return {
    title: "",
    startAt: start,
    endAt: new Date(new Date(start).getTime() + HOUR).toISOString(),
    location: "",
    meetingUrl: "",
    description: "",
    deal: null,
    owner: null,
    team: null,
    contactIds: prefill.contactId ? [prefill.contactId] : [],
    organizationIds: prefill.organizationId ? [prefill.organizationId] : [],
  };
}

/**
 * The API body: every filled field for a new meeting (with its participants
 * and organizations), only the changed fields for an edit.
 */
export function meetingBody(values: MeetingFormValues, initial?: MeetingFormValues): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown, before: unknown) => {
    if (initial ? !sameValue(value, before) : !isEmptyValue(value)) body[key] = value;
  };
  set("title", values.title.trim(), initial?.title.trim());
  set("startAt", values.startAt || null, initial?.startAt || null);
  set("endAt", values.endAt || null, initial?.endAt || null);
  set("location", values.location.trim() || null, initial?.location.trim() || null);
  set("meetingUrl", values.meetingUrl.trim() || null, initial?.meetingUrl.trim() || null);
  set("description", values.description || null, initial?.description || null);
  set("dealId", values.deal?.id ?? null, initial?.deal?.id ?? null);
  set("ownerId", values.owner?.id ?? null, initial?.owner?.id ?? null);
  set("teamId", values.team?.id ?? null, initial?.team?.id ?? null);
  if (!initial) {
    if (values.contactIds.length) body.contactIds = values.contactIds;
    if (values.organizationIds.length) body.organizationIds = values.organizationIds;
  }
  return body;
}

type Errors = Record<string, string>;

function errorsOf(error: unknown): Errors {
  if (!(error instanceof ApiError) || !error.fields) return {};
  return Object.fromEntries(Object.entries(error.fields).map(([key, messages]) => [key, messages.join(" ")]));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <FieldGroup className="grid gap-4 sm:grid-cols-2">{children}</FieldGroup>
      </CardContent>
    </Card>
  );
}

function FieldMessage({ id, error }: { id: string; error?: string }) {
  return error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null;
}

function MeetingForm({
  meeting,
  prefill,
  onReload,
}: {
  meeting?: Meeting;
  prefill?: { contactId?: string; organizationId?: string; deal?: Ref | null };
  onReload?: () => void;
}) {
  const t = useT(meetingMessages);
  const tc = useT(common);
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const catalog = useFieldCatalog("meeting");
  const initial = useRef(meeting ? meetingFormValues(meeting) : undefined);
  const [values, setValues] = useState<MeetingFormValues>(() => {
    const start = meetingFormValues(meeting, prefill);
    return prefill?.deal ? { ...start, deal: prefill.deal } : start;
  });
  const [errors, setErrors] = useState<Errors>({});
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const fields = catalog.data?.fields ?? [];
  const writable = (key: string) => fields.find((field) => field.key === key)?.writable ?? true;
  const set = <K extends keyof MeetingFormValues>(key: K, value: MeetingFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));
  const described = (id: string, hint?: boolean) =>
    errors[id] ? `meeting-${id}-error` : hint ? `meeting-${id}-hint` : undefined;

  /** A new start moves the end along, keeping the duration. */
  const setStart = (startAt: string | null) =>
    setValues((current) => {
      const before = current.startAt ? new Date(current.startAt).getTime() : NaN;
      const end = current.endAt ? new Date(current.endAt).getTime() : NaN;
      const next = startAt ? new Date(startAt).getTime() : NaN;
      const endAt =
        Number.isFinite(before) && Number.isFinite(end) && Number.isFinite(next)
          ? new Date(next + (end - before)).toISOString()
          : current.endAt;
      return { ...current, startAt, endAt };
    });

  const validate = (): Errors => {
    const found: Errors = {};
    if (!values.title.trim()) found.title = t("titleRequired");
    if (values.startAt === "") found.startAt = t("invalidTime");
    else if (!values.startAt) found.startAt = t("startRequired");
    if (values.endAt === "") found.endAt = t("invalidTime");
    else if (values.startAt && values.endAt && values.endAt < values.startAt)
      found.endAt = t("endBeforeStart");
    return found;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const invalid = validate();
    if (Object.keys(invalid).length) {
      setErrors(invalid);
      document.getElementById(`meeting-${Object.keys(invalid)[0]}`)?.focus();
      return;
    }
    setPending(true);
    setErrors({});
    try {
      if (meeting) {
        const body = meetingBody(values, initial.current);
        if (Object.keys(body).length)
          await api.patch(`/meetings/${meeting.id}`, { ...body, version: meeting.version });
        toast.success(t("saved"));
        await queryClient.invalidateQueries({ queryKey: meetingKeys.all });
        await navigate({ to: "/meetings/$id", params: { id: meeting.id } });
      } else {
        const created = await api.post<Meeting>("/meetings", meetingBody(values));
        toast.success(t("created"));
        void queryClient.invalidateQueries({ queryKey: meetingKeys.all });
        await navigate({ to: "/meetings/$id", params: { id: created.id } });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && !error.fields) setConflict(true);
      else {
        const fieldErrors = errorsOf(error);
        setErrors(fieldErrors);
        toast.error(errorMessage(error));
        const first = Object.keys(fieldErrors)[0];
        if (first) document.getElementById(`meeting-${first.split(".")[0]}`)?.focus();
      }
    } finally {
      setPending(false);
    }
  };

  const textField = (
    key: "title" | "location" | "meetingUrl",
    options: { type?: string; wide?: boolean; hint?: string } = {},
  ) => {
    const id = `meeting-${key}`;
    return (
      <Field data-invalid={!!errors[key]} className={options.wide ? "sm:col-span-2" : undefined}>
        <FieldLabel htmlFor={id}>{key === "title" ? t("meetingTitle") : t(key)}</FieldLabel>
        <Input
          id={id}
          type={options.type ?? "text"}
          value={values[key]}
          disabled={!writable(key)}
          required={key === "title"}
          aria-invalid={errors[key] ? true : undefined}
          aria-describedby={described(key, !!options.hint)}
          onChange={(event) => set(key, event.target.value)}
        />
        {options.hint ? <FieldDescription id={`${id}-hint`}>{options.hint}</FieldDescription> : null}
        <FieldMessage id={id} error={errors[key]} />
      </Field>
    );
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-6">
      {conflict ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t("conflict")}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setConflict(false);
                onReload?.();
              }}
            >
              {t("reload")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <Section title={t("details")}>
        {textField("title", { wide: true })}
        <Field data-invalid={!!errors.startAt}>
          <FieldLabel htmlFor="meeting-startAt">{t("startAt")}</FieldLabel>
          <DateTimeInput
            id="meeting-startAt"
            value={values.startAt}
            disabled={!writable("startAt")}
            required
            aria-invalid={errors.startAt ? true : undefined}
            aria-describedby={described("startAt", true)}
            onChange={setStart}
          />
          <FieldDescription id="meeting-startAt-hint">
            {t("timeZoneHint", { zone: me.preferences.timeZone })}
          </FieldDescription>
          <FieldMessage id="meeting-startAt" error={errors.startAt} />
        </Field>
        <Field data-invalid={!!errors.endAt}>
          <FieldLabel htmlFor="meeting-endAt">{t("endAt")}</FieldLabel>
          <DateTimeInput
            id="meeting-endAt"
            value={values.endAt}
            disabled={!writable("endAt")}
            aria-invalid={errors.endAt ? true : undefined}
            aria-describedby={described("endAt")}
            onChange={(endAt) => set("endAt", endAt)}
          />
          <FieldMessage id="meeting-endAt" error={errors.endAt} />
        </Field>
        {textField("location")}
        {textField("meetingUrl", { type: "url", hint: t("meetingUrlHint") })}
        <Field data-invalid={!!errors.description} className="sm:col-span-2">
          <FieldLabel htmlFor="meeting-description" id="meeting-description-label">
            {t("descriptionLabel")}
          </FieldLabel>
          <RichTextEditor
            id="meeting-description"
            aria-labelledby="meeting-description-label"
            value={values.description}
            disabled={!writable("description")}
            invalid={!!errors.description}
            aria-describedby={described("description", true)}
            onChange={(html) => set("description", html)}
          />
          <FieldDescription id="meeting-description-hint">{t("descriptionHint")}</FieldDescription>
          <FieldMessage id="meeting-description" error={errors.description} />
        </Field>
      </Section>
      <Section title={meeting ? t("deal") : t("links")}>
        {meeting ? null : (
          <>
            <Field data-invalid={!!errors.contactIds} className="sm:col-span-2">
              <FieldLabel htmlFor="meeting-contactIds">{t("participants")}</FieldLabel>
              <RecordMultiPicker
                id="meeting-contactIds"
                entityType="contact"
                value={values.contactIds}
                aria-label={t("addParticipant")}
                onChange={(ids) => set("contactIds", ids)}
              />
              <FieldMessage id="meeting-contactIds" error={errors.contactIds} />
            </Field>
            <Field data-invalid={!!errors.organizationIds} className="sm:col-span-2">
              <FieldLabel htmlFor="meeting-organizationIds">{t("organizations")}</FieldLabel>
              <RecordMultiPicker
                id="meeting-organizationIds"
                entityType="organization"
                value={values.organizationIds}
                aria-label={t("addOrganization")}
                onChange={(ids) => set("organizationIds", ids)}
              />
              <FieldMessage id="meeting-organizationIds" error={errors.organizationIds} />
            </Field>
          </>
        )}
        <Field data-invalid={!!errors.dealId}>
          <FieldLabel htmlFor="meeting-dealId">{t("deal")}</FieldLabel>
          <RecordPicker
            id="meeting-dealId"
            entityType="deal"
            value={values.deal}
            disabled={!writable("dealId")}
            noneLabel={t("noDeal")}
            aria-describedby={described("dealId")}
            onChange={(deal) => set("deal", deal)}
          />
          <FieldMessage id="meeting-dealId" error={errors.dealId} />
        </Field>
      </Section>
      <Section title={t("ownership")}>
        <Field data-invalid={!!errors.ownerId}>
          <FieldLabel htmlFor="meeting-ownerId">{tc("owner")}</FieldLabel>
          <UserPicker
            id="meeting-ownerId"
            value={values.owner}
            disabled={!writable("ownerId")}
            noneLabel={tc("none")}
            onChange={(owner) => set("owner", owner)}
          />
          <FieldMessage id="meeting-ownerId" error={errors.ownerId} />
        </Field>
        <Field data-invalid={!!errors.teamId}>
          <FieldLabel htmlFor="meeting-teamId">{tc("team")}</FieldLabel>
          <TeamPicker
            id="meeting-teamId"
            value={values.team}
            disabled={!writable("teamId")}
            noneLabel={tc("none")}
            onChange={(team) => set("team", team)}
          />
          <FieldMessage id="meeting-teamId" error={errors.teamId} />
        </Field>
      </Section>
      <div className="bg-background/95 sticky bottom-0 flex justify-end gap-2 border-t py-3 backdrop-blur">
        <Button asChild variant="outline">
          <Link to={meeting ? `/meetings/${meeting.id}` : "/meetings"}>{tc("cancel")}</Link>
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : null}
          {pending ? tc("saving") : tc("save")}
        </Button>
      </div>
    </form>
  );
}

function NotAllowed({ back }: { back: string }) {
  const tc = useT(common);
  return (
    <Page>
      <EmptyState
        title={tc("forbidden")}
        action={
          <Button asChild variant="outline">
            <Link to={back}>{tc("back")}</Link>
          </Button>
        }
      />
    </Page>
  );
}

function NewMeetingPage() {
  const t = useT(meetingMessages);
  const isMember = useHasRole("member");
  const search = newMeetingRoute.useSearch();
  const dealLabels = useRecordLabels(
    search.dealId ? "deal" : undefined,
    search.dealId ? [search.dealId] : [],
  );
  if (!isMember) return <NotAllowed back="/meetings" />;
  if (search.dealId && dealLabels.isPending) return <LoadingState />;
  const deal = search.dealId ? { id: search.dealId, label: dealLabels.data?.[search.dealId] ?? "" } : null;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("newMeetingTitle")} />
      <MeetingForm
        prefill={{
          contactId: search.contactId,
          organizationId: search.organizationId,
          deal: deal?.label ? deal : null,
        }}
      />
    </Page>
  );
}

function EditMeetingPage() {
  const t = useT(meetingMessages);
  const isMember = useHasRole("member");
  const { id } = editMeetingRoute.useParams();
  const meeting = useQuery(meetingQuery(id));
  if (meeting.isPending) return <LoadingState />;
  if (meeting.isError) return <ErrorState error={meeting.error} onRetry={() => void meeting.refetch()} />;
  if (!isMember || !levelAtLeast(meeting.data.access, "write") || meeting.data.deletedAt)
    return <NotAllowed back={`/meetings/${id}`} />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("editMeetingTitle", { name: meeting.data.title })} />
      <MeetingForm key={meeting.data.id} meeting={meeting.data} onReload={() => void meeting.refetch()} />
    </Page>
  );
}

export const newMeetingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/meetings/new",
  validateSearch: z.object({
    contactId: z.uuid().optional().catch(undefined),
    organizationId: z.uuid().optional().catch(undefined),
    dealId: z.uuid().optional().catch(undefined),
  }),
  component: NewMeetingPage,
});

export const editMeetingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/meetings/$id/edit",
  component: EditMeetingPage,
});
