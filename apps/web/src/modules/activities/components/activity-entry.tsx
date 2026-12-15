import { attendanceLinksSchema } from "@crm/shared/api/attendance";
import { useId, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowRightLeft,
  CalendarClock,
  CalendarCheck,
  ClipboardList,
  Info,
  Mail,
  Pencil,
  Phone,
  Send,
  StickyNote,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import type { Activity, ActivityType } from "@crm/shared/api/activities";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { Field, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { Spinner } from "@meldgrove/ui/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@meldgrove/ui/alert-dialog";
import { DateInput, dateErrorKey } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFormatter, useMe } from "@/hooks/use-me";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useUnsavedChanges } from "@/lib/unsaved";
import { messages } from "../messages";
import { useDeleteActivity, useUpdateActivity } from "../api";
import { entityPath } from "../lib/entity-links";
import { fromZonedInput, toZonedInput } from "../lib/zoned-time";
import { submitOnModEnter } from "./activity-composer";

export const ACTIVITY_ICONS: Record<ActivityType, LucideIcon> = {
  note: StickyNote,
  call: Phone,
  attendance: CalendarCheck,
  meeting: CalendarClock,
  email: Mail,
  stage_change: ArrowRightLeft,
  form_submission: ClipboardList,
  mailing: Send,
  system: Info,
};

const OPEN_LABELS = {
  email: "open_email",
  form: "open_form",
  mailing: "open_mailing",
  deal: "open_deal",
  contact: "open_contact",
  organization: "open_organization",
  segment: "open_segment",
} as const;

/** Metadata ids that point to a page when `related` names something else. */
const METADATA_LINKS = [
  ["formId", "form"],
  ["mailingId", "mailing"],
  ["dealId", "deal"],
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Owner = { entityType: string; entityId: string };

/** The page an entry links to, other than the record the timeline belongs to. */
export function relatedLink(activity: Activity, owner: Owner): { href: string; type: string } | null {
  const candidates: { type: string; id: string }[] = [];
  if (activity.related) candidates.push(activity.related);
  for (const [key, type] of METADATA_LINKS) {
    const value = activity.metadata[key];
    if (typeof value === "string" && UUID.test(value)) candidates.push({ type, id: value });
  }
  for (const candidate of candidates) {
    if (candidate.type === owner.entityType && candidate.id === owner.entityId) continue;
    const href = entityPath(candidate.type, candidate.id);
    if (href) return { href, type: candidate.type };
  }
  return null;
}

function humanize(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Metadata keys the CRM writes itself; their labels are translated. */
const KNOWN_KEYS = [
  "status",
  "previousStatus",
  "direction",
  "origin",
  "from",
  "snippet",
  "outcome",
  "reason",
  "source",
  "email",
  "recipients",
] as const;
type KnownKey = (typeof KNOWN_KEYS)[number];

/** Values of those keys that have a translation (email statuses, …). */
const KNOWN_VALUES = {
  source: ["manual", "hub", "calendar"],
  status: [
    "pending",
    "cancelled",
    "queued",
    "sent",
    "failed",
    "delivered",
    "bounced",
    "complained",
    "received",
    "unknown",
  ],
  direction: ["outbound", "inbound"],
  origin: ["sent", "logged", "mailing"],
  outcome: ["created", "matched", "none"],
  reason: ["unsubscribed", "bounced", "complained", "manual"],
} as const;

type ValueKey = {
  [K in keyof typeof KNOWN_VALUES]: `${K}_${(typeof KNOWN_VALUES)[K][number]}`;
}[keyof typeof KNOWN_VALUES];

const isKnownKey = (key: string): key is KnownKey => (KNOWN_KEYS as readonly string[]).includes(key);

/** The message key of a metadata value, when it has one (`previousStatus` uses the statuses). */
function valueKey(key: string, value: unknown): ValueKey | null {
  const group = key === "previousStatus" ? "status" : key;
  if (typeof value !== "string" || !(group in KNOWN_VALUES)) return null;
  const values = KNOWN_VALUES[group as keyof typeof KNOWN_VALUES] as readonly string[];
  return values.includes(value) ? (`${group}_${value}` as ValueKey) : null;
}

/** Plain metadata values worth showing: no ids, no nested data, no subject (the title). */
export function metadataDetails(metadata: Record<string, unknown>): [string, string | number | boolean][] {
  return Object.entries(metadata)
    .filter(
      (entry): entry is [string, string | number | boolean] =>
        ["string", "number", "boolean"].includes(typeof entry[1]) &&
        entry[1] !== "" &&
        !/id$/i.test(entry[0]) &&
        entry[0] !== "subject",
    )
    .slice(0, 8);
}

function EditForm(props: { activity: Activity; owner: Owner; onDone: () => void }) {
  const t = useT(messages);
  const c = useT(common);
  const tr = useT(recordMessages);
  const timeZone = useMe().preferences.timeZone;
  const id = useId();
  const initialWhen = toZonedInput(new Date(props.activity.occurredAt), timeZone);
  const [title, setTitle] = useState(props.activity.title ?? "");
  const [body, setBody] = useState(props.activity.body ?? "");
  const [when, setWhen] = useState(initialWhen);
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({});
  const update = useUpdateActivity(props.owner.entityType, props.owner.entityId);
  useUnsavedChanges(
    title !== (props.activity.title ?? "") || body !== (props.activity.body ?? "") || when !== initialWhen,
    { inTab: true },
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Ctrl/⌘ + Enter submits even while the button is disabled.
    if (update.isPending) return;
    if (!title.trim() && !body.trim()) {
      setErrors({ title: [t("contentRequired")] });
      return;
    }
    const problem = when !== initialWhen ? dateErrorKey(when) : null;
    if (problem) {
      setErrors({ occurredAt: [tr(problem)] });
      return;
    }
    const occurredAt = when !== initialWhen ? fromZonedInput(when, timeZone) : null;
    update.mutate(
      {
        activity: props.activity,
        patch: {
          title: title.trim() || null,
          body: body.trim() || null,
          ...(occurredAt ? { occurredAt: occurredAt.toISOString() } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success(t("updated"));
          props.onDone();
        },
        onError: (error) => {
          setErrors(error instanceof ApiError && error.fields ? error.fields : {});
          toast.error(errorMessage(error));
        },
      },
    );
  };

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field>
          <FieldLabel htmlFor={`${id}-title`}>{t("title")}</FieldLabel>
          <Input
            id={`${id}-title`}
            value={title}
            maxLength={500}
            autoFocus
            onChange={(event) => setTitle(event.target.value)}
            aria-invalid={errors.title?.length ? true : undefined}
          />
          {errors.title?.length ? <FieldError>{errors.title[0]}</FieldError> : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-when`}>{t("occurredAt")}</FieldLabel>
          <DateInput
            id={`${id}-when`}
            type="datetime-local"
            value={when}
            onChange={setWhen}
            aria-invalid={errors.occurredAt?.length ? true : undefined}
          />
          {errors.occurredAt?.length ? <FieldError>{errors.occurredAt[0]}</FieldError> : null}
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-body`}>{t("text")}</FieldLabel>
        <Textarea
          id={`${id}-body`}
          value={body}
          rows={3}
          maxLength={50_000}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={submitOnModEnter}
        />
        {errors.body?.length ? <FieldError>{errors.body[0]}</FieldError> : null}
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={props.onDone}>
          {c("cancel")}
        </Button>
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? <Spinner /> : null}
          {c("save")}
        </Button>
      </div>
    </form>
  );
}

function DeleteButton(props: { activity: Activity; owner: Owner }) {
  const t = useT(messages);
  const c = useT(common);
  const remove = useDeleteActivity(props.owner.entityType, props.owner.entityId);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t("delete")} title={t("delete")}>
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("deleteText")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{c("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() =>
              remove.mutate(props.activity, {
                onSuccess: () => toast.success(t("deleted")),
                onError: (error) => toast.error(errorMessage(error)),
              })
            }
          >
            {c("delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One timeline entry. Manual entries the person may change get inline edit and delete. */
export function ActivityEntry(props: { activity: Activity; owner: Owner }) {
  const { activity, owner } = props;
  const t = useT(messages);
  const c = useT(common);
  const formatter = useFormatter();
  const [editing, setEditing] = useState(false);
  const Icon = ACTIVITY_ICONS[activity.type] ?? Info;
  const typeLabel = t(`type_${activity.type}`);
  const subject = typeof activity.metadata.subject === "string" ? activity.metadata.subject : null;
  const heading =
    activity.title ||
    (activity.type === "email" ? subject || t("noSubject") : activity.body ? null : typeLabel);
  const link = relatedLink(activity, owner);
  const details = metadataDetails(activity.metadata);
  const links =
    activity.type === "attendance" ? attendanceLinksSchema.safeParse(activity.metadata.sources) : null;
  const foreign = activity.entityType !== owner.entityType || activity.entityId !== owner.entityId;
  const foreignHref = foreign ? entityPath(activity.entityType, activity.entityId) : null;

  return (
    <li className="flex gap-3">
      <div
        className="bg-muted text-muted-foreground mt-1 flex size-8 shrink-0 items-center justify-center rounded-full"
        aria-hidden
      >
        <Icon className="size-4" />
      </div>
      <article className="bg-card min-w-0 flex-1 rounded-lg border p-3" aria-label={heading ?? typeLabel}>
        {editing ? (
          <EditForm activity={activity} owner={owner} onDone={() => setEditing(false)} />
        ) : (
          <>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                {heading ? <p className="text-sm font-medium break-words">{heading}</p> : null}
                <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
                  <span>{typeLabel}</span>
                  <span aria-hidden>·</span>
                  <time dateTime={activity.occurredAt} title={formatter.dateTime(activity.occurredAt)}>
                    {formatter.time(activity.occurredAt)}
                  </time>
                  {links?.success
                    ? links.data.map((source) => (
                        <a
                          key={source.provider}
                          className="text-primary underline-offset-4 hover:underline"
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {t(source.provider === "event" ? "eventProvider" : "zoomProvider")}
                        </a>
                      ))
                    : null}
                  {activity.actor.label ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>{t("by", { name: activity.actor.label })}</span>
                    </>
                  ) : null}
                  {foreign && activity.entityLabel ? (
                    foreignHref ? (
                      <Badge variant="outline" asChild>
                        <Link to={foreignHref}>{activity.entityLabel}</Link>
                      </Badge>
                    ) : (
                      <Badge variant="outline">{activity.entityLabel}</Badge>
                    )
                  ) : null}
                </p>
              </div>
              {activity.canEdit ? (
                <div className="flex shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("edit")}
                    title={t("edit")}
                    onClick={() => setEditing(true)}
                  >
                    <Pencil />
                  </Button>
                  <DeleteButton activity={activity} owner={owner} />
                </div>
              ) : activity.canRetract ? (
                <DeleteButton activity={activity} owner={owner} />
              ) : null}
            </div>
            {activity.body ? (
              <p className="mt-2 text-sm break-words whitespace-pre-wrap">{activity.body}</p>
            ) : null}
            {details.length > 0 ? (
              <dl className="text-muted-foreground mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs">
                {details.map(([key, value]) => {
                  const translated = valueKey(key, value);
                  return (
                    <div key={key} className="contents">
                      <dt>{isKnownKey(key) ? t(`meta_${key}`) : humanize(key)}</dt>
                      <dd className="break-words">
                        {translated
                          ? t(translated)
                          : typeof value === "boolean"
                            ? value
                              ? c("yes")
                              : c("no")
                            : String(value)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            ) : null}
            {link ? (
              <Link
                to={link.href}
                className="text-primary mt-2 inline-block text-sm underline-offset-4 hover:underline"
              >
                {t(OPEN_LABELS[link.type as keyof typeof OPEN_LABELS])}
              </Link>
            ) : null}
          </>
        )}
      </article>
    </li>
  );
}
