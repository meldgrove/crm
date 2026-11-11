import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, CalendarRange, Pencil, Plus, Trash2 } from "lucide-react";
import type { Event, EventSession } from "@crm/shared/api/events";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/states";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useLocale, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useInvalidateEvents } from "../api";
import { formatEventWhen } from "../format";
import { eventMessages } from "../messages";
import { fromZonedInput, toZonedInput, ZonedDateTimeField } from "../zoned-time";

/** Up and down buttons that move an item in a list (keyboard and screen reader friendly). */
export function ReorderButtons(props: {
  name: string;
  index: number;
  count: number;
  disabled?: boolean;
  onMove: (from: number, to: number) => void;
}) {
  const t = useT(eventMessages);
  return (
    <div className="flex gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("moveUp", { name: props.name })}
        disabled={props.disabled || props.index === 0}
        onClick={() => props.onMove(props.index, props.index - 1)}
      >
        <ArrowUp />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("moveDown", { name: props.name })}
        disabled={props.disabled || props.index === props.count - 1}
        onClick={() => props.onMove(props.index, props.index + 1)}
      >
        <ArrowDown />
      </Button>
    </div>
  );
}

/** `ids` with the item at `from` moved to `to`. */
export function moved(ids: string[], from: number, to: number): string[] {
  const next = [...ids];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

type SessionValues = {
  title: string;
  startAt: string;
  endAt: string;
  location: string;
  speakers: string;
  description: string;
};

function SessionDialog(props: {
  event: Event;
  session: EventSession | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const invalidate = useInvalidateEvents();
  const zone = props.event.timeZone;
  const [values, setValues] = useState<SessionValues>(() => ({
    title: props.session?.title ?? "",
    startAt: toZonedInput(props.session?.startAt ?? props.event.startAt, zone),
    endAt: toZonedInput(props.session?.endAt, zone),
    location: props.session?.location ?? "",
    speakers: props.session?.speakers ?? "",
    description: props.session?.description ?? "",
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (key: keyof SessionValues, value: string) =>
    setValues((current) => ({ ...current, [key]: value }));
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      props.session
        ? api.patch(`/events/${props.event.id}/sessions/${props.session.id}`, body)
        : api.post(`/events/${props.event.id}/sessions`, body),
    onSuccess: async () => {
      toast.success(t("sessionSaved"));
      await invalidate();
      props.onOpenChange(false);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.fields) {
        setErrors(
          Object.fromEntries(Object.entries(error.fields).map(([key, list]) => [key, list.join(" ")])),
        );
      }
      toast.error(errorMessage(error));
    },
  });

  const submit = (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    const local: Record<string, string> = {};
    if (!values.title.trim()) local.title = t("titleRequired");
    const start = fromZonedInput(values.startAt, zone, true);
    const end = fromZonedInput(values.endAt, zone);
    for (const [key, result] of [
      ["startAt", start],
      ["endAt", end],
    ] as const) {
      if ("error" in result)
        local[key] = result.error === "missing" ? t("timeMissing") : t("timeSkipped", { zone });
    }
    setErrors(local);
    if (Object.keys(local).length || "error" in start || "error" in end) return;
    save.mutate({
      title: values.title.trim(),
      startAt: start.iso,
      endAt: end.iso,
      location: values.location.trim() || null,
      speakers: values.speakers.trim() || null,
      description: values.description.trim() || null,
    });
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{props.session ? t("editSession") : t("addSession")}</DialogTitle>
            <DialogDescription>{t("timesInZone", { zone })}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field className="sm:col-span-2" data-invalid={!!errors.title}>
              <FieldLabel htmlFor="session-title">
                {t("sessionTitle")}
                <span aria-hidden> *</span>
              </FieldLabel>
              <Input
                id="session-title"
                value={values.title}
                required
                aria-invalid={errors.title ? true : undefined}
                onChange={(change) => set("title", change.target.value)}
              />
              {errors.title ? <FieldError>{errors.title}</FieldError> : null}
            </Field>
            <ZonedDateTimeField
              id="session-startAt"
              label={t("startAt")}
              value={values.startAt}
              timeZone={zone}
              required
              error={errors.startAt}
              onChange={(value) => set("startAt", value)}
            />
            <ZonedDateTimeField
              id="session-endAt"
              label={t("endAt")}
              value={values.endAt}
              timeZone={zone}
              error={errors.endAt}
              onChange={(value) => set("endAt", value)}
            />
            <Field>
              <FieldLabel htmlFor="session-location">{t("sessionLocation")}</FieldLabel>
              <Input
                id="session-location"
                value={values.location}
                onChange={(change) => set("location", change.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="session-speakers">{t("speakers")}</FieldLabel>
              <Input
                id="session-speakers"
                value={values.speakers}
                onChange={(change) => set("speakers", change.target.value)}
              />
            </Field>
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor="session-description">{t("sessionDescription")}</FieldLabel>
              <Textarea
                id="session-description"
                rows={3}
                value={values.description}
                onChange={(change) => set("description", change.target.value)}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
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

export function SessionsTab({ event, canWrite }: { event: Event; canWrite: boolean }) {
  const t = useT(eventMessages);
  const tc = useT(common);
  const locale = useLocale();
  const invalidate = useInvalidateEvents();
  const [editing, setEditing] = useState<EventSession | "new" | null>(null);
  const [removing, setRemoving] = useState<EventSession | null>(null);
  const sessions = event.sessions;
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post(`/events/${event.id}/sessions/order`, { ids }),
    onSuccess: () => invalidate(),
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="flex flex-col gap-4">
      {canWrite ? (
        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={() => setEditing("new")}>
            <Plus />
            {t("addSession")}
          </Button>
        </div>
      ) : null}
      {sessions.length === 0 ? (
        <EmptyState icon={<CalendarRange />} title={t("noSessions")} description={t("noSessionsText")} />
      ) : (
        <ol className="flex flex-col gap-3">
          {sessions.map((session, index) => (
            <li key={session.id}>
              <Card>
                <CardContent className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="font-medium break-words">{session.title}</h3>
                    <p className="text-muted-foreground text-sm">
                      {formatEventWhen({ ...session, timeZone: event.timeZone }, locale)}
                      {session.location ? ` · ${session.location}` : ""}
                    </p>
                    {session.speakers ? <p className="text-sm">{session.speakers}</p> : null}
                    {session.description ? (
                      <p className="text-muted-foreground mt-1 text-sm">{session.description}</p>
                    ) : null}
                  </div>
                  {canWrite ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <ReorderButtons
                        name={session.title}
                        index={index}
                        count={sessions.length}
                        disabled={reorder.isPending}
                        onMove={(from, to) =>
                          reorder.mutate(
                            moved(
                              sessions.map((item) => item.id),
                              from,
                              to,
                            ),
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${tc("edit")}: ${session.title}`}
                        onClick={() => setEditing(session)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${tc("delete")}: ${session.title}`}
                        onClick={() => setRemoving(session)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}
      {editing ? (
        <SessionDialog
          key={editing === "new" ? "new" : editing.id}
          event={event}
          session={editing === "new" ? null : editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("deleteSessionTitle", { name: removing?.title ?? "" })}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          try {
            await api.delete(`/events/${event.id}/sessions/${removing!.id}`);
            toast.success(t("sessionDeleted"));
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
