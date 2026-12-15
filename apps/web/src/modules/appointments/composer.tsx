import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { MeetingEntry, MeetingPreview, MeetingReceipt } from "@crm/shared/api/appointments";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { Field, FieldDescription, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@meldgrove/ui/toggle-group";
import { useFormatter, useHasRole, useMe } from "@/hooks/use-me";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useUnsavedChanges } from "@/lib/unsaved";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { activityKeys } from "../activities/api";
import { fromZonedInput, toZonedInput } from "../activities/lib/zoned-time";
import { messages } from "./messages";

function MeetingForm({ contactId, close }: { contactId: string; close: () => void }) {
  const t = useT(messages),
    c = useT(common),
    formatter = useFormatter();
  const zone = useMe().preferences.timeZone;
  const queries = useQueryClient();
  const id = useId();
  const [operationId] = useState(() => crypto.randomUUID());
  const [source, setSource] = useState<MeetingEntry["source"]>("manual");
  const [ref, setRef] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [when, setWhen] = useState(() => toZonedInput(new Date(), zone));
  const [preview, setPreview] = useState<MeetingPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  useUnsavedChanges(Boolean(title.trim() || text.trim()), { inTab: true });
  async function review(event: FormEvent) {
    event.preventDefault();
    const occurredAt = fromZonedInput(when, zone);
    if (!occurredAt || occurredAt.getTime() > Date.now()) {
      setError(t("invalidDate"));
      return;
    }
    const entry: MeetingEntry = {
      operationId,
      contactId,
      title,
      text,
      source,
      sourceRef: source === "manual" ? null : ref,
      occurredAt: occurredAt.toISOString(),
    };
    setError("");
    setBusy(true);
    try {
      setPreview(await api.post<MeetingPreview>("/meeting-activities/preview", entry));
    } catch (e) {
      setError(
        (e instanceof ApiError && e.fields ? Object.values(e.fields).flat()[0] : null) ?? errorMessage(e),
      );
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    const { entry, confirmation, expiresAt } = preview;
    try {
      await api.post<MeetingReceipt>("/meeting-activities/confirm", {
        entry,
        confirmation,
        expiresAt,
        confirmed: true,
      });
      void queries.invalidateQueries({ queryKey: activityKeys.all });
      void queries.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(t("done"));
      close();
    } catch (e) {
      // After an ambiguous response keep the exact payload and operation ID.
      // A retry can recover a saved receipt even once the preview has expired.
      const ambiguous = !(e instanceof ApiError) || e.status >= 500;
      setUncertain(ambiguous);
      setError(ambiguous ? t("retry") : errorMessage(e));
      if (!ambiguous) setPreview(null);
    } finally {
      setBusy(false);
    }
  }
  const cancel = (
    <Button type="button" variant="ghost" disabled={busy} onClick={close}>
      {c("cancel")}
    </Button>
  );
  const feedback = error ? <FieldError role="alert">{error}</FieldError> : null;

  if (preview)
    return (
      <section
        aria-label={t("preview")}
        className="bg-card space-y-3 rounded-lg border p-3 text-sm break-words"
      >
        <h3 className="font-medium">{t("preview")}</h3>
        <p>
          {t("destination")} · <strong>{preview.contact.name}</strong>{" "}
          <span className="text-muted-foreground">{preview.contact.id}</span>
        </p>
        <p>
          {t(preview.entry.source)} · {formatter.dateTime(preview.entry.occurredAt)} ({zone})
        </p>
        <h4 className="font-semibold">{preview.entry.title}</h4>
        <p className="whitespace-pre-wrap">{preview.entry.text}</p>
        <div>
          <h4 className="font-medium">{t("audience")}</h4>
          <p>{t(preview.organizationWide ? "all" : "restricted")}</p>
        </div>
        <p className="text-muted-foreground">{t("copy")}</p>
        {feedback}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void confirm()}>
            {uncertain ? c("retry") : t("save")}
          </Button>
          {!uncertain ? (
            <Button type="button" disabled={busy} variant="outline" onClick={() => setPreview(null)}>
              {c("back")}
            </Button>
          ) : null}
          {cancel}
        </div>
      </section>
    );

  return (
    <form className="bg-card space-y-3 rounded-lg border p-3" aria-label={t("log")} onSubmit={review}>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        className="flex-wrap"
        aria-label={t("source")}
        disabled={busy}
        value={source}
        onValueChange={(value) => {
          if (value) {
            setSource(value as MeetingEntry["source"]);
            setRef("");
            setError("");
          }
        }}
      >
        {(["manual", "calendar", "hub"] as const).map((s) => (
          <ToggleGroupItem key={s} value={s}>
            {t(s)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {source !== "manual" ? (
        <Field>
          <FieldLabel htmlFor={id + "-ref"}>{t(source === "calendar" ? "calendarRef" : "hubRef")}</FieldLabel>
          <Input
            id={id + "-ref"}
            value={ref}
            required
            autoComplete="off"
            disabled={busy}
            maxLength={2048}
            onChange={(event) => setRef(event.target.value)}
          />
          <FieldDescription>{t("hint")}</FieldDescription>
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor={id + "-title"}>{t("title")}</FieldLabel>
        <Input
          id={id + "-title"}
          required
          disabled={busy}
          maxLength={250}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={id + "-time"}>{t("when", { zone })}</FieldLabel>
        <Input
          type="datetime-local"
          id={id + "-time"}
          required
          disabled={busy}
          value={when}
          onChange={(event) => setWhen(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={id + "-text"}>{t("text")}</FieldLabel>
        <Textarea
          id={id + "-text"}
          disabled={busy}
          maxLength={4000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </Field>
      {feedback}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {t("preview")}
        </Button>
        {cancel}
      </div>
    </form>
  );
}

export function MeetingComposer({ contactId }: { contactId: string }) {
  const [open, setOpen] = useState(false);
  const t = useT(messages);
  if (!useHasRole("member")) return null;
  return open ? (
    <MeetingForm contactId={contactId} close={() => setOpen(false)} />
  ) : (
    <Button variant="outline" onClick={() => setOpen(true)}>
      {t("log")}
    </Button>
  );
}
