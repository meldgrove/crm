import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Event } from "@crm/shared/api/events";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { Textarea } from "@meldgrove/ui/textarea";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { RichTextEditor } from "@/components/rich-text-editor";
import { FieldInput } from "@/components/records/field-input";
import { useFieldCatalog } from "@/components/records/hooks";
import { TeamPicker, UserPicker } from "@/components/records/pickers";
import { groupCustomFields } from "@/components/records/properties-panel";
import { TagInput } from "@/components/records/tag-input";
import { useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { customKeyOf, isEmptyValue, sameValue, type Ref } from "@/lib/records";
import { TimeZoneSelect } from "@/modules/admin/components/time-zone-select";
import { appRoute } from "@/routes/app";
import { eventKeys, eventQuery } from "./api";
import { eventMessages } from "./messages";
import { fromZonedInput, toZonedInput, ZonedDateTimeField } from "./zoned-time";

const TEXT_KEYS = [
  "title",
  "slug",
  "eventType",
  "summary",
  "locationName",
  "locationAddress",
  "onlineUrl",
  "coverImageUrl",
] as const;
type TextKey = (typeof TEXT_KEYS)[number];
const FLAG_KEYS = [
  "isOnline",
  "registrationOpen",
  "waitlistEnabled",
  "requireConfirmation",
  "isListed",
] as const;
type FlagKey = (typeof FLAG_KEYS)[number];
const TIME_KEYS = ["startAt", "endAt", "registrationDeadline"] as const;
type TimeKey = (typeof TIME_KEYS)[number];

export type EventFormValues = Record<TextKey, string> &
  Record<FlagKey, boolean> &
  Record<TimeKey, string> & {
    description: string;
    timeZone: string;
    locale: "en" | "de";
    capacity: string;
    owner: Ref | null;
    team: Ref | null;
    tags: string[];
    customFields: Record<string, unknown>;
  };

/** Form values of an event; times as wall-clock time in the event's zone. */
export function eventFormValues(
  event: Event | undefined,
  defaults: { timeZone: string; locale: "en" | "de" },
): EventFormValues {
  const timeZone = event?.timeZone ?? defaults.timeZone;
  return {
    ...(Object.fromEntries(TEXT_KEYS.map((key) => [key, event?.[key] ?? ""])) as Record<TextKey, string>),
    isOnline: event?.isOnline ?? false,
    registrationOpen: event?.registrationOpen ?? true,
    waitlistEnabled: event?.waitlistEnabled ?? true,
    requireConfirmation: event?.requireConfirmation ?? true,
    isListed: event?.isListed ?? true,
    startAt: toZonedInput(event?.startAt, timeZone),
    endAt: toZonedInput(event?.endAt, timeZone),
    registrationDeadline: toZonedInput(event?.registrationDeadline, timeZone),
    description: event?.description ?? "",
    timeZone,
    locale: event?.locale ?? defaults.locale,
    capacity: event?.capacity == null ? "" : String(event.capacity),
    owner: event?.owner ?? null,
    team: event?.team ?? null,
    tags: event?.tags ?? [],
    customFields: { ...(event?.customFields ?? {}) },
  };
}

type Errors = Record<string, string>;
type Translate = ReturnType<typeof useT<(typeof eventMessages)["en"]>>;

function cleanCustom(value: unknown): unknown {
  if (typeof value === "string") return value.trim() || null;
  return isEmptyValue(value) && !Array.isArray(value) ? null : value;
}

/**
 * The API body, or field errors: every filled field for a new event, only
 * changed fields for an edit. Times are converted in the chosen zone, so a
 * changed zone moves every time with it.
 */
export function eventBody(
  values: EventFormValues,
  initial: EventFormValues | undefined,
  t: Translate,
): { body: Record<string, unknown>; errors: Errors } {
  const body: Record<string, unknown> = {};
  const errors: Errors = {};
  const set = (key: string, value: unknown, before: unknown) => {
    if (initial ? !sameValue(value, before) : !isEmptyValue(value)) body[key] = value;
  };
  if (!values.title.trim()) errors.title = t("titleRequired");
  for (const key of TEXT_KEYS)
    set(key, values[key].trim() || null, initial ? initial[key].trim() || null : undefined);
  for (const key of FLAG_KEYS) {
    if (!initial || values[key] !== initial[key]) body[key] = values[key];
  }
  const zoneChanged = initial !== undefined && values.timeZone !== initial.timeZone;
  for (const key of TIME_KEYS) {
    const result = fromZonedInput(values[key], values.timeZone, key === "startAt");
    if ("error" in result) {
      errors[key] =
        result.error === "missing" ? t("timeMissing") : t("timeSkipped", { zone: values.timeZone });
      continue;
    }
    if (!initial || zoneChanged || values[key] !== initial[key]) {
      if (initial || result.iso) body[key] = result.iso;
    }
  }
  set("timeZone", values.timeZone, initial?.timeZone);
  if (!initial || values.locale !== initial.locale) body.locale = values.locale;
  const description = values.description.replace(/<p><\/p>/g, "").trim() ? values.description : null;
  set("description", description, initial ? initial.description || null : undefined);
  const capacity = values.capacity.trim() ? Number(values.capacity) : null;
  set(
    "capacity",
    capacity,
    initial ? (initial.capacity.trim() ? Number(initial.capacity) : null) : undefined,
  );
  set("ownerId", values.owner?.id ?? null, initial?.owner?.id ?? null);
  set("teamId", values.team?.id ?? null, initial?.team?.id ?? null);
  set("tags", values.tags, initial?.tags);
  const custom: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values.customFields)) {
    const clean = cleanCustom(value);
    if (initial ? !sameValue(clean, cleanCustom(initial.customFields[key])) : !isEmptyValue(clean))
      custom[key] = clean;
  }
  if (Object.keys(custom).length) body.customFields = custom;
  return { body, errors };
}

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

export function EventForm({ event, onReload }: { event?: Event; onReload?: () => void }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const catalog = useFieldCatalog("event");
  const defaults = { timeZone: me.organization.defaultTimeZone, locale: me.organization.defaultLocale };
  const initial = useRef(event ? eventFormValues(event, defaults) : undefined);
  const [values, setValues] = useState<EventFormValues>(() => eventFormValues(event, defaults));
  const [errors, setErrors] = useState<Errors>({});
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const fields = catalog.data?.fields ?? [];
  const writable = (key: string) => fields.find((field) => field.key === key)?.writable ?? true;
  const set = <K extends keyof EventFormValues>(key: K, value: EventFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const describe = (id: string, error?: string, hint?: boolean) =>
    [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;

  const text = (
    key: TextKey,
    options: {
      type?: string;
      wide?: boolean;
      multiline?: boolean;
      hint?: string;
      required?: boolean;
      placeholder?: string;
    } = {},
  ) => {
    const id = `event-${key}`;
    const error = errors[key];
    const props = {
      id,
      value: values[key],
      disabled: !writable(key),
      placeholder: options.placeholder,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": describe(id, error, Boolean(options.hint)),
    };
    return (
      <Field key={key} data-invalid={!!error} className={options.wide ? "sm:col-span-2" : undefined}>
        <FieldLabel htmlFor={id}>
          {key === "title" ? t("eventTitle") : t(key)}
          {options.required ? <span aria-hidden> *</span> : null}
        </FieldLabel>
        {options.multiline ? (
          <Textarea {...props} rows={3} onChange={(change) => set(key, change.target.value)} />
        ) : (
          <Input
            {...props}
            type={options.type ?? "text"}
            required={options.required}
            onChange={(change) => set(key, change.target.value)}
          />
        )}
        {options.hint ? <FieldDescription id={`${id}-hint`}>{options.hint}</FieldDescription> : null}
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
    );
  };

  const flag = (key: FlagKey, hint?: string) => {
    const id = `event-${key}`;
    return (
      <Field key={key} orientation="horizontal" className="sm:col-span-2">
        <Switch
          id={id}
          checked={values[key]}
          disabled={!writable(key)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onCheckedChange={(checked) => set(key, checked)}
        />
        <div className="flex flex-col gap-0.5">
          <FieldLabel htmlFor={id}>{t(key)}</FieldLabel>
          {hint ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
        </div>
      </Field>
    );
  };

  const time = (key: TimeKey, required = false) => (
    <ZonedDateTimeField
      key={key}
      id={`event-${key}`}
      label={t(key === "registrationDeadline" ? "registrationDeadline" : key)}
      value={values[key]}
      timeZone={values.timeZone}
      required={required}
      disabled={!writable(key)}
      error={errors[key]}
      onChange={(value) => set(key, value)}
    />
  );

  const submit = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    const { body, errors: local } = eventBody(values, initial.current, t);
    if (Object.keys(local).length) {
      setErrors(local);
      document.getElementById(`event-${Object.keys(local)[0]}`)?.focus();
      return;
    }
    setPending(true);
    setErrors({});
    try {
      if (event) {
        if (Object.keys(body).length)
          await api.patch(`/events/${event.id}`, { ...body, version: event.version });
        toast.success(t("saved"));
        await queryClient.invalidateQueries({ queryKey: eventKeys.all });
        await navigate({ to: "/events/$id", params: { id: event.id } });
      } else {
        const created = await api.post<Event>("/events", body);
        toast.success(t("created"));
        void queryClient.invalidateQueries({ queryKey: eventKeys.all });
        await navigate({ to: "/events/$id", params: { id: created.id } });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && !error.fields) setConflict(true);
      else {
        const fieldErrors = errorsOf(error);
        setErrors(fieldErrors);
        toast.error(errorMessage(error));
        const first = Object.keys(fieldErrors)[0];
        if (first) document.getElementById(`event-${first.replace(/^customFields\./, "custom-")}`)?.focus();
      }
    } finally {
      setPending(false);
    }
  };

  const customInput = (field: FieldDescriptor) => {
    const key = customKeyOf(field.key);
    const id = `event-custom-${key}`;
    const error = errors[`customFields.${key}`] ?? errors[field.key];
    return (
      <Field
        key={field.key}
        data-invalid={!!error}
        className={field.kind === "textarea" ? "sm:col-span-2" : undefined}
      >
        <FieldLabel htmlFor={id}>
          {field.label}
          {field.required ? <span aria-hidden> *</span> : null}
        </FieldLabel>
        <FieldInput
          id={id}
          field={field}
          value={values.customFields[key]}
          disabled={!field.writable}
          invalid={!!error}
          describedBy={error ? `${id}-error` : undefined}
          onChange={(value) => set("customFields", { ...values.customFields, [key]: value })}
        />
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
    );
  };

  const sections = catalog.data ? groupCustomFields(catalog.data.fields, catalog.data.groups) : [];
  return (
    <form onSubmit={(change) => void submit(change)} noValidate className="flex flex-col gap-6">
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
      <Section title={t("basics")}>
        {text("title", { wide: true, required: true })}
        {text("slug", { hint: t("slugHint") })}
        {text("eventType", { placeholder: t("eventTypePlaceholder") })}
        {text("summary", { wide: true, multiline: true, hint: t("summaryHint") })}
        <Field className="sm:col-span-2" data-invalid={!!errors.description}>
          <FieldLabel id="event-description-label">{t("description")}</FieldLabel>
          <RichTextEditor
            id="event-description"
            aria-labelledby="event-description-label"
            value={values.description}
            disabled={!writable("description")}
            invalid={!!errors.description}
            onChange={(html) => set("description", html)}
          />
          {errors.description ? <FieldError>{errors.description}</FieldError> : null}
        </Field>
      </Section>
      <Section title={t("dateTime")}>
        <Field className="sm:col-span-2" data-invalid={!!errors.timeZone}>
          <FieldLabel htmlFor="event-timeZone">{t("timeZone")}</FieldLabel>
          <TimeZoneSelect
            id="event-timeZone"
            value={values.timeZone}
            onChange={(zone) => set("timeZone", zone)}
            placeholder={t("searchTimeZone")}
            empty={t("noTimeZone")}
            invalid={!!errors.timeZone}
            disabled={!writable("timeZone")}
          />
          {errors.timeZone ? <FieldError>{errors.timeZone}</FieldError> : null}
        </Field>
        {time("startAt", true)}
        {time("endAt")}
      </Section>
      <Section title={t("place")}>
        {text("locationName")}
        {text("locationAddress", { multiline: true })}
        {flag("isOnline", t("isOnlineHint"))}
        {values.isOnline ? text("onlineUrl", { type: "url", wide: true }) : null}
      </Section>
      <Section title={t("registration")}>
        <Field data-invalid={!!errors.capacity}>
          <FieldLabel htmlFor="event-capacity">{t("capacity")}</FieldLabel>
          <Input
            id="event-capacity"
            type="number"
            min={1}
            inputMode="numeric"
            value={values.capacity}
            disabled={!writable("capacity")}
            aria-invalid={errors.capacity ? true : undefined}
            aria-describedby={describe("event-capacity", errors.capacity, true)}
            onChange={(change) => set("capacity", change.target.value)}
          />
          <FieldDescription id="event-capacity-hint">{t("capacityHint")}</FieldDescription>
          {errors.capacity ? <FieldError id="event-capacity-error">{errors.capacity}</FieldError> : null}
        </Field>
        {time("registrationDeadline")}
        {flag("registrationOpen")}
        {flag("waitlistEnabled")}
        {flag("requireConfirmation", t("requireConfirmationHint"))}
        {flag("isListed")}
        <Field>
          <FieldLabel htmlFor="event-locale">{t("locale")}</FieldLabel>
          <Select value={values.locale} onValueChange={(locale) => set("locale", locale as "en" | "de")}>
            <SelectTrigger id="event-locale" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="en">{t("language_en")}</SelectItem>
              <SelectItem value="de">{t("language_de")}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        {text("coverImageUrl", { type: "url" })}
      </Section>
      <Section title={t("ownership")}>
        <Field data-invalid={!!errors.ownerId}>
          <FieldLabel htmlFor="event-ownerId">{tc("owner")}</FieldLabel>
          <UserPicker
            id="event-ownerId"
            value={values.owner}
            disabled={!writable("ownerId")}
            noneLabel={tc("none")}
            onChange={(owner) => set("owner", owner)}
          />
          {errors.ownerId ? <FieldError>{errors.ownerId}</FieldError> : null}
        </Field>
        <Field data-invalid={!!errors.teamId}>
          <FieldLabel htmlFor="event-teamId">{tc("team")}</FieldLabel>
          <TeamPicker
            id="event-teamId"
            value={values.team}
            disabled={!writable("teamId")}
            noneLabel={tc("none")}
            onChange={(team) => set("team", team)}
          />
          {errors.teamId ? <FieldError>{errors.teamId}</FieldError> : null}
        </Field>
        <Field data-invalid={!!errors.tags} className="sm:col-span-2">
          <FieldLabel htmlFor="event-tags">{tc("tags")}</FieldLabel>
          <TagInput
            id="event-tags"
            value={values.tags}
            disabled={!writable("tags")}
            onChange={(tags) => set("tags", tags)}
          />
          {errors.tags ? <FieldError>{errors.tags}</FieldError> : null}
        </Field>
      </Section>
      {sections.map((section) => (
        <Section key={section.id ?? "other"} title={section.name ?? t("properties")}>
          {section.fields.map(customInput)}
        </Section>
      ))}
      <div className="bg-background/95 sticky bottom-0 flex justify-end gap-2 border-t py-3 backdrop-blur">
        <Button asChild variant="outline">
          <Link to={event ? `/events/${event.id}` : "/events"}>{tc("cancel")}</Link>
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

function NewEventPage() {
  const t = useT(eventMessages);
  const isMember = useHasRole("member");
  if (!isMember) return <NotAllowed back="/events" />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("newEventTitle")} />
      <EventForm />
    </Page>
  );
}

function EditEventPage() {
  const t = useT(eventMessages);
  const isMember = useHasRole("member");
  const { id } = editEventRoute.useParams();
  // The form saves with the version it was loaded with: background refetches (a session
  // edited in another tab raises the version) must not replace an open draft; Reload does.
  const event = useQuery({ ...eventQuery(id), refetchOnWindowFocus: false, refetchOnReconnect: false });
  if (event.isPending) return <LoadingState />;
  if (event.isError) return <ErrorState error={event.error} onRetry={() => void event.refetch()} />;
  if (!isMember || !levelAtLeast(event.data.access, "write") || event.data.deletedAt)
    return <NotAllowed back={`/events/${id}`} />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("editEventTitle", { name: event.data.title })} />
      <EventForm
        key={`${event.data.id}-${event.data.version}`}
        event={event.data}
        onReload={() => void event.refetch()}
      />
    </Page>
  );
}

export const newEventRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events/new",
  component: NewEventPage,
});

export const editEventRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events/$id/edit",
  component: EditEventPage,
});
