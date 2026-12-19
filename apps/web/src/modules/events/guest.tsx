import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CalendarDays, MapPin, Video } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Input } from "@meldgrove/ui/input";
import { NativeSelect } from "@meldgrove/ui/native-select";
import { Textarea } from "@meldgrove/ui/textarea";
import { LoadingState } from "@meldgrove/ui/states";
import { UIProvider } from "@meldgrove/ui/i18n";
import type { Field, PublicPage } from "@crm/shared/api/events";
import { pickLocale } from "@crm/shared/locales";
import { LocaleContext } from "@/i18n";
import { readAnswers } from "./form-data";
import { useEventsT, type EventT } from "./messages";

export function guestPage(id: string) {
  const root = createRoot(document.getElementById("root")!);
  const locale = pickLocale(navigator.language);
  document.documentElement.lang = locale;
  return (token: string) =>
    root.render(
      <LocaleContext.Provider value={locale}>
        <UIProvider locale={locale}>
          <main className="mx-auto max-w-xl px-5 py-12">
            <Register key={token} id={id} token={token} />
          </main>
        </UIProvider>
      </LocaleContext.Provider>,
    );
}

function Question({ field }: { field: Field }) {
  const t = useEventsT();
  const label = field.label + (field.required ? "" : " (" + t("optional") + ")");
  const props = { name: field.id, required: field.required };
  if (field.type === "multiple")
    return (
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 font-medium wrap-anywhere">
          {label}
          {field.required && (
            <span className="text-muted-foreground ml-1 font-normal">{t("atLeastOne")}</span>
          )}
        </legend>
        {field.options?.map((option, i) => (
          <div key={option} className="flex items-start gap-2">
            <Checkbox className="mt-0.5" name={field.id} value={option} id={field.id + i} />
            <label htmlFor={field.id + i}>{option}</label>
          </div>
        ))}
      </fieldset>
    );
  if (field.type === "checkbox")
    return (
      <div className="flex items-start gap-2">
        <Checkbox className="mt-0.5" id={field.id} {...props} value="yes" />
        <label htmlFor={field.id}>{label}</label>
      </div>
    );
  return (
    <label className="grid min-w-0 gap-1.5 font-medium">
      {label}
      {field.type === "single" ? (
        <NativeSelect wrapperClassName="w-full" {...props}>
          <option value="">{t("chooseOne")}</option>
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
      ) : field.type === "textarea" ? (
        <Textarea {...props} rows={3} maxLength={1000} />
      ) : (
        <Input {...props} maxLength={200} />
      )}
    </label>
  );
}

const times = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function status(t: EventT, state: string) {
  switch (state) {
    case "pending":
      return t("confirmHint");
    case "invited":
      return t("claim");
    case "registered":
      return t("confirmed");
    case "waitlisted":
      return t("waiting");
    case "attended":
      return t("checkedIn");
    case "cancelled":
      return t("cancelledPlace");
    default:
      return t("unavailable");
  }
}

class GuestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/public/event-api/" + path, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  const answer = await response.json();
  if (!response.ok) throw new GuestError(response.status, answer?.error?.message);
  return answer;
}

type Outcome = { state?: "registered" | "waitlisted"; token?: string };

export function Register({ id, token }: { id: string; token: string }) {
  const t = useEventsT();
  const path = "public/" + encodeURIComponent(id);
  const [data, setData] = useState<PublicPage | null>();
  const [pending, setPending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [privateLink, setPrivateLink] = useState(token);

  useEffect(() => {
    const abort = new AbortController();
    void request<PublicPage>(path, { token: token || undefined }, abort.signal)
      .then((page) => {
        if (!abort.signal.aborted) setData(page);
      })
      .catch(() => {
        if (!abort.signal.aborted) setData(null);
      });
    return () => abort.abort();
  }, [path, token]);

  if (data === undefined) return <LoadingState />;
  if (!data) return <p role="status">{t("unavailable")}</p>;
  const { event, sessions, person } = data;
  const available = sessions.filter((session) => Date.parse(session.starts) > Date.now());
  const closed = event.status !== "published" || !available.length;
  const mayRegister = !closed && (!person || person.state === "invited");
  const confirmed = person?.state === "registered" || person?.state === "attended";

  async function submit(action: string, form?: FormData) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (action === "cancel") {
        await request(action, { token: privateLink });
        setDone(t("cancelledPlace"));
        return;
      }
      const result = await request<Outcome>(action, {
        revision: event.revision,
        token: privateLink || undefined,
        ...(form
          ? { name: form.get("name"), email: form.get("email"), answers: readAnswers(t, event.fields, form) }
          : {}),
      });
      if (!result.state) {
        setDone(person ? t("latest") : t("received"));
        return;
      }
      // Accepting an invitation rotates the guest link. Keep it in memory only.
      const current = result.token ?? privateLink;
      setPrivateLink(current);
      try {
        setData(await request<PublicPage>(path, { token: current }));
      } catch {
        setDone(status(t, result.state) + " " + t("latest"));
      }
    } catch (err) {
      if (err instanceof GuestError && err.status === 409) {
        // A session changed. Refresh its details without discarding form input.
        try {
          setData(await request<PublicPage>(path, { token: privateLink || undefined }));
        } catch {
          setData(null);
        }
      }
      setError(
        err instanceof Error && !(err instanceof SyntaxError || err instanceof TypeError) && err.message
          ? err.message
          : t("retry"),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <article className="grid min-w-0 gap-6 wrap-anywhere">
      <header className="grid min-w-0 gap-3">
        <CalendarDays className="size-8" aria-hidden />
        <h1 className="text-2xl font-semibold tracking-tight">{event.title}</h1>
        {event.description && <p className="whitespace-pre-line">{event.description}</p>}
      </header>
      <section className="grid min-w-0 gap-2">
        <p className="text-sm text-muted-foreground">
          {t("zone", { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}
        </p>
        <div className="grid min-w-0 divide-y rounded-xl border bg-card px-5">
          {sessions.map((s) => (
            <div key={s.id} className="grid min-w-0 gap-1 py-4">
              <strong>{s.title}</strong>
              <p className="text-muted-foreground text-sm">
                {times.formatRange(new Date(s.starts), new Date(s.ends))}
              </p>
              {s.location && (
                <p className="mt-1 flex gap-2 text-sm">
                  <MapPin aria-hidden className="mt-0.5 size-4 shrink-0" />
                  {s.location}
                </p>
              )}
              {confirmed && event.status === "published" && !done && s.meetingUrl && (
                <Button asChild variant="outline" className="mt-2 justify-self-start">
                  <a href={s.meetingUrl} target="_blank" rel="noopener noreferrer">
                    <Video />
                    {t("join")}
                  </a>
                </Button>
              )}
            </div>
          ))}
        </div>
      </section>
      {done ? (
        <p role="status">{done}</p>
      ) : (
        <>
          {event.status === "cancelled" ? (
            <p role="status">{t("cancelledEvent")}</p>
          ) : closed && !confirmed ? (
            <p role="status">{t("closed")}</p>
          ) : (
            person && (
              <p role="status" className="font-medium">
                {status(t, person.state)}
              </p>
            )
          )}
          {!closed && person?.state === "pending" && (
            <Button disabled={pending} onClick={() => void submit("confirm")}>
              {t("confirm")}
            </Button>
          )}
          {mayRegister && (
            <form
              className="grid min-w-0 gap-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void submit("register/" + form.get("session"), form);
              }}
            >
              {sessions.length === 1 ? (
                <input type="hidden" name="session" value={sessions[0]!.id} />
              ) : (
                <label className="grid min-w-0 gap-1.5 font-medium">
                  {t("session")}
                  <NativeSelect wrapperClassName="w-full" name="session" required>
                    {available.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} · {times.format(new Date(s.starts))}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              )}
              <label className="grid min-w-0 gap-1.5 font-medium">
                {t("name")}
                <Input name="name" autoComplete="name" maxLength={180} required />
              </label>
              <label className="grid min-w-0 gap-1.5 font-medium">
                {t("email")}
                <Input
                  name="email"
                  type="email"
                  autoComplete="email"
                  defaultValue={person?.email ?? ""}
                  readOnly={!!person}
                  maxLength={254}
                  required
                />
              </label>
              {event.fields.map((f) => (
                <Question key={f.id} field={f} />
              ))}
              <Button disabled={pending}>{t("register")}</Button>
            </form>
          )}
          {!closed && person && ["pending", "registered", "waitlisted", "invited"].includes(person.state) && (
            <Button disabled={pending} variant="outline" onClick={() => setCancelling(true)}>
              {t(person.state === "invited" ? "decline" : "cancelRegistration")}
            </Button>
          )}
        </>
      )}
      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={t("cancelAsk")}
        confirmLabel={t(person?.state === "invited" ? "decline" : "cancelRegistration")}
        destructive
        onConfirm={() => submit("cancel")}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </article>
  );
}
