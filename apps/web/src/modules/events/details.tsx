import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarDays, Copy, Download, ExternalLink, MapPin, Pencil, RefreshCw, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { seatStates, type Delivery, type Details, type Field, type Person } from "@crm/shared/api/events";
import { useFormatter } from "@/hooks/use-me";
import { api, errorMessage } from "@/lib/api";
import { guestState, useEventsT } from "./messages";
import { Invitations } from "./invitations";
import { answerText, downloadParticipants, matches } from "./participants";

function DeliveryStatus({ delivery }: { delivery: Delivery }) {
  const t = useEventsT();
  const format = useFormatter();
  const { kind, status, due, sent, attempts } = delivery;
  const types: Record<string, string> = {
    pending: t("mail_pending"),
    invited: t("mail_invited"),
    registered: t("mail_registered"),
    waitlisted: t("mail_waitlisted"),
    updated: t("mail_updated"),
    cancelled: t("mail_cancelled"),
    reminder: t("mail_reminder"),
    rsvp: t("mail_rsvp"),
  };
  return (
    <p className={status === "failed" || status === "unknown" ? "text-destructive" : "text-muted-foreground"}>
      {types[kind] ?? kind} · {t(status, { time: format.dateTime(sent ?? due), count: attempts })}
    </p>
  );
}

type Change = { path: string; payload: object; remove?: boolean };
type Confirmation = { title: string; label: string; change: Change; destructive?: boolean };

function Roster({
  rows,
  fields,
  status,
  future,
  pending,
  change,
  ask,
}: {
  rows: Person[];
  fields: Field[];
  status: string;
  future: boolean;
  pending: boolean;
  change: (action: Change) => void;
  ask: (dialog: Confirmation) => void;
}) {
  const t = useEventsT();
  const [limit, setLimit] = useState(50);
  const open = status === "published";
  return (
    <>
      <ul className="divide-y border-t">
        {rows.slice(0, limit).map((p) => {
          const path = "/events/participants/" + p.id;
          const answers = fields
            .map((field) => ({ field, value: answerText(field, p.answers, t("yes")) }))
            .filter((a) => a.value);
          return (
            <li key={p.id} className="grid min-w-0 gap-2 py-4 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 wrap-anywhere">
                  <strong className="font-medium">{p.name || p.email || t("unnamed")}</strong>
                  {p.name && p.email && <p className="text-muted-foreground text-sm">{p.email}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">{guestState(t, p.state)}</span>
                  {open && p.state === "registered" && (
                    <Button
                      size="sm"
                      disabled={pending}
                      onClick={() => change({ path, payload: { action: "check-in" } })}
                    >
                      {t("checkIn")}
                    </Button>
                  )}
                  {(open || status === "completed") && p.state === "attended" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => change({ path, payload: { action: "undo" } })}
                    >
                      {t("undo")}
                    </Button>
                  )}
                  {open && future && ["pending", "registered", "invited", "waitlisted"].includes(p.state) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() =>
                        ask({
                          title: t("cancelPlaceAsk"),
                          label: t("cancelPlace"),
                          destructive: true,
                          change: { path, payload: { action: "cancel" } },
                        })
                      }
                    >
                      {t("cancelPlace")}
                    </Button>
                  )}
                  {open && future && p.needsLink && p.email && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() =>
                        ask({
                          title: t("reissueAsk", { email: p.email! }),
                          label: t("reissue"),
                          change: { path, payload: { action: "reissue" } },
                        })
                      }
                    >
                      {t("reissue")}
                    </Button>
                  )}
                  {open && future && p.state === "cancelled" && p.email && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() =>
                        ask({
                          title: t("againAsk", { email: p.email! }),
                          label: t("again"),
                          change: { path: "/events/invite/" + p.occurrence_id, payload: { email: p.email } },
                        })
                      }
                    >
                      {t("again")}
                    </Button>
                  )}
                </div>
              </div>
              {!!p.deliveries.length && (
                <div className="text-sm">
                  {p.deliveries.map((d, i) => (
                    <DeliveryStatus key={i} delivery={d} />
                  ))}
                </div>
              )}
              {!!answers.length && (
                <details className="text-sm">
                  <summary className="cursor-pointer">{t("answers")}</summary>
                  <dl className="mt-2 grid gap-2 wrap-anywhere">
                    {answers.map(({ field, value }) => (
                      <div key={field.id}>
                        <dt className="font-medium">{field.label}</dt>
                        <dd className="whitespace-pre-line">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > limit && (
        <Button variant="outline" onClick={() => setLimit(limit + 50)}>
          {t("more", { count: rows.length - limit })}
        </Button>
      )}
    </>
  );
}

export function EventDetails({
  data,
  canInviteSegments,
  refresh,
}: {
  data: Details;
  canInviteSegments: boolean;
  refresh: () => Promise<void>;
}) {
  const t = useEventsT();
  const format = useFormatter();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [dialog, ask] = useState<Confirmation>();
  const [search, setSearch] = useState("");
  const { event, sessions, people } = data;
  const { id, revision } = event;
  const open = event.status === "published";
  const draft = event.status === "draft";
  const {
    isPending: pending,
    mutate: change,
    mutateAsync,
  } = useMutation({
    mutationFn: ({ path, payload }: Change) => api.post(path, payload),
    onSuccess: async (_, action) => {
      toast.success(t(action.remove ? "deleted" : "updated"));
      if (action.remove) await navigate({ to: "/events" });
      await client.invalidateQueries({ queryKey: ["events"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const query = search.trim().toLowerCase();
  const filtered = query ? people.filter((p) => matches(p, query)) : people;
  const groups = Map.groupBy(people, (p) => p.occurrence_id);
  const shown = query ? Map.groupBy(filtered, (p) => p.occurrence_id) : groups;
  function transition(status: "published" | "cancelled" | "completed") {
    const action = { path: "/events/" + id + "/status", payload: { revision, status } };
    if (status === "published") change(action);
    else
      ask({
        title: t(status === "completed" ? "finishAsk" : "cancelEventAsk"),
        label: t(status === "completed" ? "finish" : "cancelEvent"),
        change: action,
        destructive: status === "cancelled",
      });
  }
  return (
    <>
      <header className="grid min-w-0 gap-3">
        <p className="text-sm text-muted-foreground">
          {t(event.visibility)} · {t(event.status)}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{event.title}</h1>
        {event.description && <p className="whitespace-pre-line wrap-anywhere">{event.description}</p>}
        {!!event.fields.length && (
          <details className="text-sm">
            <summary className="cursor-pointer">
              {t("questions")} ({event.fields.length})
            </summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 wrap-anywhere">
              {event.fields.map((f) => (
                <li key={f.id}>
                  {f.label}
                  {f.required && <span className="text-muted-foreground"> · {t("required")}</span>}
                </li>
              ))}
            </ol>
          </details>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {draft && (
            <Button disabled={pending} onClick={() => transition("published")}>
              {t("publish")}
            </Button>
          )}
          {open && event.visibility === "public" && (
            <>
              <Button asChild>
                <a href={data.publicUrl} target="_blank" rel="noreferrer">
                  <ExternalLink />
                  {t("publicLink")}
                </a>
              </Button>
              <Button
                variant="outline"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(data.publicUrl);
                    toast.success(t("copied"));
                  } catch {
                    toast.error(t("retry"));
                  }
                }}
              >
                <Copy />
                {t("copyLink")}
              </Button>
            </>
          )}
          {(draft || open) && (
            <Button variant="outline" asChild>
              <Link to="/events" search={{ event: id, edit: true }}>
                <Pencil />
                {t(draft ? "editDraft" : "editEvent")}
              </Link>
            </Button>
          )}
          {draft && (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() =>
                ask({
                  title: t("deleteAsk"),
                  label: t("delete"),
                  destructive: true,
                  change: { path: "/events/" + id + "/delete", payload: { revision }, remove: true },
                })
              }
            >
              {t("delete")}
            </Button>
          )}
          {open && (
            <>
              <Button variant="outline" disabled={pending} onClick={() => transition("completed")}>
                {t("finish")}
              </Button>
              <Button variant="ghost" disabled={pending} onClick={() => transition("cancelled")}>
                {t("cancelEvent")}
              </Button>
            </>
          )}
        </div>
      </header>
      {!draft && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              className="min-w-0 grow basis-60"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t("search")}
              placeholder={t("search")}
            />
            <Button variant="outline" disabled={pending} onClick={() => void refresh()}>
              <RefreshCw />
              {t("refresh")}
            </Button>
            <Button
              variant="outline"
              disabled={!filtered.length}
              onClick={() => downloadParticipants({ ...data, people: filtered })}
            >
              <Download />
              {t(query ? "exportMatches" : "export")}
            </Button>
          </div>
          {query && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("matchCount", { shown: filtered.length, total: people.length })}
            </p>
          )}
        </div>
      )}
      {sessions.map((s) => {
        const rows = groups.get(s.id) ?? [];
        const selected = shown.get(s.id) ?? [];
        const count = (state: string) => rows.filter((p) => p.state === state).length;
        const future = Date.parse(s.starts) > Date.now();
        return (
          <section
            key={s.id}
            aria-labelledby={"session-" + s.id}
            className={
              query && !selected.length ? "hidden" : "grid min-w-0 gap-4 rounded-xl border bg-card p-4 sm:p-5"
            }
          >
            <header className="grid min-w-0 gap-2 wrap-anywhere">
              <h2 className="text-lg font-semibold" id={"session-" + s.id}>
                {s.title}
              </h2>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                <p className="flex items-center gap-2">
                  <CalendarDays className="size-4 shrink-0" />
                  {format.dateTime(s.starts)} –{" "}
                  {format.date(s.starts) === format.date(s.ends)
                    ? format.time(s.ends)
                    : format.dateTime(s.ends)}
                </p>
                {s.location && (
                  <p className="flex items-center gap-2">
                    <MapPin className="size-4 shrink-0" />
                    {s.location}
                  </p>
                )}
                {s.meetingUrl && (
                  <a
                    href={s.meetingUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 text-primary underline-offset-4 hover:underline"
                  >
                    <Video className="size-4" />
                    {t("join")}
                  </a>
                )}
              </div>
            </header>
            {draft ? (
              <p className="text-sm">
                {t("seats")} · {format.number(s.capacity)}
              </p>
            ) : (
              <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 p-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  [t("invited"), count("invited")],
                  [t("pending"), count("pending")],
                  [t("booked"), rows.filter((p) => seatStates.includes(p.state)).length + " / " + s.capacity],
                  [t("waitlisted"), count("waitlisted")],
                  [t("attended"), count("attended")],
                  [t("cancelled"), count("cancelled")],
                ].map(([label, value]) => (
                  <div key={label} className="min-w-0 wrap-anywhere">
                    <dt className="text-sm text-muted-foreground">{label}</dt>
                    <dd className="text-lg tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {open && future && (
              <Invitations
                canInviteSegments={canInviteSegments}
                session={s.id}
                revision={revision}
                refresh={refresh}
              />
            )}
            {selected.length > 0 && (
              <Roster
                key={query}
                rows={selected}
                fields={event.fields}
                status={event.status}
                future={future}
                pending={pending}
                change={change}
                ask={ask}
              />
            )}
          </section>
        );
      })}
      {dialog && (
        <ConfirmDialog
          open
          onOpenChange={(v) => {
            if (!v) ask(undefined);
          }}
          title={dialog.title}
          confirmLabel={dialog.label}
          destructive={dialog.destructive}
          onConfirm={() => mutateAsync(dialog.change)}
        />
      )}
    </>
  );
}
