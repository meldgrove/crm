import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { NativeSelect } from "@meldgrove/ui/native-select";
import { SecretInput } from "@meldgrove/ui/secret-input";
import { PageHeader } from "@meldgrove/ui/page";
import { seatStates, type Details, type Field, type Person } from "@crm/shared/api/events";
import { DraftConflict, useDraft } from "@/components/draft";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useModuleEnabled } from "@/lib/modules";
import { needsOptions, prepareFields, prepareSession, sessionDraft, type SessionDraft } from "./form-data";
import { useEventsT } from "./messages";

function initial(details?: Details) {
  const event = details?.event;
  return {
    title: event?.title ?? "",
    description: event?.description ?? "",
    visibility: event?.visibility ?? "invitation",
    fields: event?.fields ?? [],
    sessions: details?.sessions.map(sessionDraft) ?? [sessionDraft()],
    reminderHours: String(event?.reminder_hours ?? 24),
    rsvpHours: String(event?.rsvp_hours ?? 0),
  };
}

function SessionEditor({
  session,
  index,
  people,
  published,
  update,
  remove,
}: {
  session: SessionDraft;
  index: number;
  people: Person[];
  published: boolean;
  update: (patch: Partial<SessionDraft>) => void;
  remove?: () => void;
}) {
  const t = useEventsT();
  const { original } = session;
  const booked = people.filter((p) => seatStates.includes(p.state)).length;
  const locked =
    published &&
    original &&
    (Date.parse(original.starts) <= Date.now() || people.some((p) => p.state === "attended"));
  return (
    <fieldset className="grid min-w-0 gap-4 rounded-xl border p-4 sm:p-5" disabled={locked}>
      <legend className="px-1 text-base font-medium">
        {t("session")} {index + 1}
      </legend>
      {locked && <p className="text-muted-foreground">{t("lockedSession")}</p>}
      <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
        <label>
          {t("sessionName")}
          <Input
            value={session.title}
            onChange={(e) => update({ title: e.target.value })}
            required
            maxLength={180}
          />
        </label>
        <label>
          {t("seats")}
          <Input
            type="number"
            value={session.capacity}
            onChange={(e) => update({ capacity: e.target.value })}
            required
            min={Math.max(1, booked)}
            max={100000}
          />
          {booked > 0 && (
            <span className="font-normal text-muted-foreground">{t("taken", { count: booked })}</span>
          )}
        </label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {(["starts", "ends"] as const).map((part) => (
          <label key={part}>
            {t(part === "starts" ? "start" : "end")}
            <Input
              type="datetime-local"
              value={session[part]}
              onChange={(e) => update({ [part]: e.target.value })}
              required
            />
          </label>
        ))}
      </div>
      <label>
        {t("location")}
        <Input
          maxLength={300}
          placeholder={t("venue")}
          value={session.location}
          onChange={(e) => update({ location: e.target.value })}
        />
      </label>
      <div className="grid gap-1.5">
        <label htmlFor={"meeting-" + index}>{t("meetingUrl")}</label>
        <SecretInput
          id={"meeting-" + index}
          autoComplete="off"
          inputMode="url"
          maxLength={2048}
          placeholder="https://"
          value={session.meetingUrl}
          onChange={(e) => update({ meetingUrl: e.target.value })}
          aria-describedby={"meetingHint-" + index}
        />
        <p className="text-muted-foreground" id={"meetingHint-" + index}>
          {t("linkHint")}
        </p>
      </div>
      {remove && (
        <Button type="button" className="justify-self-start" variant="ghost" size="sm" onClick={remove}>
          {t("removeSession")}
        </Button>
      )}
    </fieldset>
  );
}

function QuestionEditor({
  fields,
  locked,
  onChange,
}: {
  fields: Field[];
  locked: boolean;
  onChange: (fields: Field[]) => void;
}) {
  const t = useEventsT();
  function update(id: string, patch: Partial<Field>) {
    onChange(fields.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }
  return (
    <section className="grid gap-4">
      <div>
        <h2 className="text-lg font-semibold">{t("questions")}</h2>
        <p className="text-muted-foreground">
          {t("info")} {locked && t("fixed")}
        </p>
      </div>
      {fields.map((field, index) =>
        locked ? (
          <p key={field.id} className="wrap-anywhere">
            {field.label} · {t(field.type)} · {t(field.required ? "required" : "optional")}
          </p>
        ) : (
          <fieldset key={field.id} className="grid min-w-0 gap-4 rounded-xl border p-4 sm:p-5">
            <legend className="px-1 text-base font-medium">
              {t("question")} {index + 1}
            </legend>
            <div className="grid gap-4 sm:grid-cols-[1fr_13rem]">
              <label>
                {t("question")}
                <Input
                  required
                  maxLength={200}
                  value={field.label}
                  onChange={(e) => update(field.id, { label: e.target.value })}
                />
              </label>
              <label>
                {t("answerType")}
                <NativeSelect
                  wrapperClassName="w-full"
                  value={field.type}
                  onChange={(e) => update(field.id, { type: e.target.value as Field["type"] })}
                >
                  {(["text", "textarea", "single", "multiple", "checkbox"] as const).map((type) => (
                    <option key={type} value={type}>
                      {t(type)}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>
            {needsOptions(field.type) && (
              <label>
                {t("choices")}
                <Textarea
                  rows={3}
                  required
                  value={field.options?.join("\n") ?? ""}
                  onChange={(e) => update(field.id, { options: e.target.value.split("\n") })}
                />
                <span className="font-normal text-muted-foreground">{t("perLine")}</span>
              </label>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id={field.id}
                  checked={field.required}
                  onCheckedChange={(v) => update(field.id, { required: v === true })}
                />
                <label htmlFor={field.id}>{t("required")}</label>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onChange(fields.filter((f) => f.id !== field.id))}
              >
                {t("removeQuestion")}
              </Button>
            </div>
          </fieldset>
        ),
      )}
      {!locked && (
        <Button
          type="button"
          variant="outline"
          className="justify-self-start"
          disabled={fields.length >= 20}
          onClick={() =>
            onChange([...fields, { id: crypto.randomUUID(), label: "", type: "text", required: false }])
          }
        >
          <Plus />
          {t("addQuestion")}
        </Button>
      )}
    </section>
  );
}

export function EventEditor({ details }: { details?: Details }) {
  const t = useEventsT();
  const navigate = useNavigate();
  const client = useQueryClient();
  const automation = useModuleEnabled("automation");
  const event = details?.event;
  const published = event?.status === "published";
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const draft = useDraft(details, initial, {
    versionOf: (d) => d.event.revision,
    onReload: event
      ? () =>
          client.fetchQuery({
            queryKey: ["events", "detail", event.id],
            queryFn: () => api.get<Details>("/events/" + event.id),
            staleTime: 0,
          })
      : undefined,
  });
  const { values: v, set } = draft;
  const people = Map.groupBy(details?.people ?? [], (p) => p.occurrence_id);
  const titleLocked =
    published &&
    (details?.sessions.some((s) => Date.parse(s.starts) <= Date.now()) ||
      details?.people.some((p) => p.state === "attended"));
  async function submit(confirmed = false) {
    if (saving || draft.conflict) return;
    draft.setErrors({});
    setSaving(true);
    try {
      const body = {
        title: v.title,
        description: v.description,
        visibility: v.visibility,
        revision: draft.version,
        fields: published ? v.fields : prepareFields(t, v.fields),
        sessions: v.sessions.map((session, i) => prepareSession(t, session, i)),
        ...(automation ? { reminderHours: Number(v.reminderHours), rsvpHours: Number(v.rsvpHours) } : {}),
      };
      if (published && !confirmed) return setConfirming(true);
      const { id } = await api.post<{ id: string }>(
        event ? "/events/" + event.id + "/edit" : "/events",
        body,
      );
      await client.invalidateQueries({ queryKey: ["events"] });
      toast.success(t("saveDone"));
      await navigate({ to: "/events", search: { event: id }, ignoreBlocker: true });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.fields) draft.setErrors(error.fields);
        if (event && error.status === 409) {
          // A capacity conflict can be corrected in place. Only a newer
          // revision requires reloading the saved draft.
          const latest = await api.get<Details>("/events/" + event.id).catch(() => undefined);
          if (!latest || latest.event.revision !== draft.version) draft.reject();
        }
      }
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      className="max-w-3xl"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset
        disabled={saving}
        className="grid min-w-0 gap-6 text-sm [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1.5 [&_label]:font-medium"
      >
        <PageHeader title={t(event ? (published ? "editEvent" : "editDraft") : "newEvent")} />
        {draft.conflict && <DraftConflict onReload={draft.reload} />}
        <label>
          {t("eventTitle")}
          <Input
            required
            maxLength={180}
            value={v.title}
            readOnly={titleLocked}
            onChange={(e) => set("title", e.target.value)}
          />
          {titleLocked && <span className="text-muted-foreground font-normal">{t("lockedTitle")}</span>}
        </label>
        <label>
          {t("description")}
          <Textarea
            rows={3}
            maxLength={4000}
            value={v.description}
            onChange={(e) => set("description", e.target.value)}
          />
        </label>
        <label>
          {t("access")}
          <NativeSelect
            wrapperClassName="w-full"
            disabled={published}
            value={v.visibility}
            onChange={(e) => set("visibility", e.target.value === "public" ? "public" : "invitation")}
          >
            <option value="invitation">{t("invitedOnly")}</option>
            <option value="public">{t("anyone")}</option>
          </NativeSelect>
        </label>
        <section className="grid min-w-0 gap-4">
          <div>
            <h2 className="text-lg font-semibold">{t("sessions")}</h2>
            <p className="text-muted-foreground">
              {t("zone", { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}
            </p>
          </div>
          {v.sessions.map((s, i) => (
            <SessionEditor
              key={s.key}
              session={s}
              index={i}
              published={published}
              people={people.get(s.key) ?? []}
              update={(patch) =>
                set(
                  "sessions",
                  v.sessions.map((row) => (row.key === s.key ? { ...row, ...patch } : row)),
                )
              }
              remove={
                v.sessions.length > 1 && (!published || !s.original)
                  ? () =>
                      set(
                        "sessions",
                        v.sessions.filter((row) => row.key !== s.key),
                      )
                  : undefined
              }
            />
          ))}
          <Button
            type="button"
            variant="outline"
            className="justify-self-start"
            disabled={v.sessions.length >= 100}
            onClick={() => set("sessions", [...v.sessions, sessionDraft()])}
          >
            <Plus />
            {t("addSession")}
          </Button>
        </section>
        <QuestionEditor fields={v.fields} locked={published} onChange={(fields) => set("fields", fields)} />
        <section className="grid gap-4">
          <div>
            <h2 className="text-lg font-semibold">{t("reminders")}</h2>
            <p className="text-muted-foreground">{t(automation ? "hours" : "noAutomation")}</p>
          </div>
          {automation && (
            <div className="grid gap-4 sm:grid-cols-2">
              {(["reminderHours", "rsvpHours"] as const).map((key) => (
                <label key={key}>
                  {t(key)}
                  <Input
                    type="number"
                    min={0}
                    max={8760}
                    step={1}
                    required
                    value={v[key]}
                    onChange={(e) => set(key, e.target.value)}
                  />
                </label>
              ))}
            </div>
          )}
        </section>
        {Object.keys(draft.errors).length > 0 && (
          <ul role="alert" className="text-destructive wrap-anywhere">
            {Object.entries(draft.errors).map(([field, messages]) => (
              <li key={field}>
                {field} · {messages.join(" ")}
              </li>
            ))}
          </ul>
        )}
        <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t bg-background py-3">
          <Button type="button" variant="outline" asChild>
            <Link to="/events" search={event ? { event: event.id } : {}}>
              {t("cancel")}
            </Link>
          </Button>
          <Button type="submit" disabled={draft.conflict}>
            {t(published ? "save" : "saveDraft")}
          </Button>
        </div>
      </fieldset>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("updateAsk")}
        confirmLabel={t("save")}
        onConfirm={() => submit(true)}
      />
    </form>
  );
}
