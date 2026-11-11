import { Fragment, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ScrollText } from "lucide-react";
import { AUDIT_CATEGORIES, type AuditCategory, type AuditEntry } from "@crm/shared/api/audit";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useAudit } from "../api";
import { auditMessages, usersMessages } from "../messages";
import { useActionLabel } from "../components/action-label";
import { PersonPicker } from "../components/person-picker";
import { dayStartInZone } from "../dates";

export type AuditSearch = {
  category?: AuditCategory;
  action?: string;
  entityType?: string;
  entityId?: string;
  actorId?: string;
  subjectUserId?: string;
  /** Calendar days in the person's time zone. */
  from?: string;
  to?: string;
  page?: number;
};

const PAGE_SIZE = 50;
const ALL = "all";

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  const json = JSON.stringify(value);
  return json.length > 500 ? `${json.slice(0, 500)}…` : json;
}

function Changes({ changes }: { changes: Record<string, unknown> }) {
  const t = useT(auditMessages);
  const entries = Object.entries(changes);
  if (entries.length === 0) return <p className="text-muted-foreground">{t("noChanges")}</p>;
  return (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[minmax(8rem,auto)_1fr]">
      {entries.map(([key, value]) => (
        <Fragment key={key}>
          <dt className="text-muted-foreground font-mono text-xs break-all">{key}</dt>
          <dd className="font-mono text-xs break-all whitespace-pre-wrap">
            {Array.isArray(value) && value.length === 2 ? (
              <>
                <span className="line-through opacity-70">{formatValue(value[0])}</span> →{" "}
                {formatValue(value[1])}
              </>
            ) : (
              formatValue(value)
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

function EntryRow({ entry }: { entry: AuditEntry }) {
  const t = useT(auditMessages);
  const actionLabel = useActionLabel();
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const detailsId = `audit-${entry.id}`;
  const actor =
    entry.actor.label ?? (entry.actor.kind === "system" ? t("system") : (entry.actor.id ?? t("unknown")));
  return (
    <>
      <TableRow>
        <TableCell className="align-top whitespace-nowrap">{format.dateTime(entry.createdAt)}</TableCell>
        <TableCell className="max-w-48 align-top whitespace-normal">
          <div className="break-words">{actor}</div>
          {entry.actor.kind !== "user" ? (
            <div className="text-muted-foreground text-xs">{entry.actor.kind}</div>
          ) : null}
        </TableCell>
        <TableCell className="align-top whitespace-normal">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{actionLabel(entry.action)}</span>
            {entry.category === "security" ? <Badge variant="outline">{t("security")}</Badge> : null}
          </div>
          {entry.subjectUser ? (
            <div className="text-muted-foreground text-xs">
              {t("about", { name: entry.subjectUser.name ?? entry.subjectUser.id })}
            </div>
          ) : null}
        </TableCell>
        <TableCell className="hidden align-top whitespace-normal md:table-cell">
          <div>{entry.entityType}</div>
          {entry.entityId ? (
            <code className="text-muted-foreground text-xs break-all">{entry.entityId}</code>
          ) : null}
        </TableCell>
        <TableCell className="align-top">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={open ? t("hideDetails") : t("showDetails")}
            title={open ? t("hideDetails") : t("showDetails")}
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronUp /> : <ChevronDown />}
          </Button>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailsId} className="bg-muted/30 hover:bg-muted/30">
          <TableCell colSpan={5} className="whitespace-normal">
            <div className="grid gap-3 py-1 text-sm">
              <div className="md:hidden">
                <span className="text-muted-foreground">{t("object")}: </span>
                {entry.entityType} <code className="text-xs break-all">{entry.entityId}</code>
              </div>
              <Changes changes={entry.changes} />
              <dl className="text-muted-foreground grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[minmax(8rem,auto)_1fr]">
                <dt>{t("ipAddress")}</dt>
                <dd className="break-all">{entry.ipAddress ?? "—"}</dd>
                <dt>{t("userAgent")}</dt>
                <dd className="break-all">{entry.userAgent ?? "—"}</dd>
              </dl>
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

function Filters(props: { search: AuditSearch; onApply: (search: AuditSearch) => void }) {
  const t = useT(auditMessages);
  const [draft, setDraft] = useState<AuditSearch>(props.search);
  const [subjectLabel, setSubjectLabel] = useState<string | null>(null);
  const [actorLabel, setActorLabel] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onApply({ ...draft, page: undefined });
  };
  const text = (key: "action" | "entityType" | "entityId", label: string, placeholder?: string) => (
    <Field>
      <FieldLabel htmlFor={`audit-${key}`}>{label}</FieldLabel>
      <Input
        id={`audit-${key}`}
        value={draft[key] ?? ""}
        placeholder={placeholder}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value.trim() || undefined })}
      />
    </Field>
  );
  return (
    <form
      onSubmit={submit}
      aria-label={t("filters")}
      className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-4"
    >
      <Field>
        <FieldLabel htmlFor="audit-category">{t("category")}</FieldLabel>
        <Select
          value={draft.category ?? ALL}
          onValueChange={(value) =>
            setDraft({ ...draft, category: value === ALL ? undefined : (value as AuditCategory) })
          }
        >
          <SelectTrigger id="audit-category" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allCategories")}</SelectItem>
            {AUDIT_CATEGORIES.map((category) => (
              <SelectItem key={category} value={category}>
                {t(category)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {text("action", t("action"), t("actionPlaceholder"))}
      {text("entityType", t("entityType"), "contact")}
      {text("entityId", t("entityId"))}
      <Field>
        <FieldLabel htmlFor="audit-actor">{t("who")}</FieldLabel>
        <PersonPicker
          id="audit-actor"
          value={draft.actorId ?? null}
          label={actorLabel}
          placeholder={t("anyone")}
          empty={t("emptyTitle")}
          clearLabel={t("clear")}
          onChange={(person) => {
            setActorLabel(person?.name ?? null);
            setDraft({ ...draft, actorId: person?.id });
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="audit-subject">{t("subject")}</FieldLabel>
        <PersonPicker
          id="audit-subject"
          value={draft.subjectUserId ?? null}
          label={subjectLabel}
          placeholder={t("anyone")}
          empty={t("emptyTitle")}
          clearLabel={t("clear")}
          onChange={(person) => {
            setSubjectLabel(person?.name ?? null);
            setDraft({ ...draft, subjectUserId: person?.id });
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="audit-from">{t("from")}</FieldLabel>
        <Input
          id="audit-from"
          type="date"
          value={draft.from ?? ""}
          onChange={(event) => setDraft({ ...draft, from: event.target.value || undefined })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="audit-to">{t("to")}</FieldLabel>
        <Input
          id="audit-to"
          type="date"
          value={draft.to ?? ""}
          onChange={(event) => setDraft({ ...draft, to: event.target.value || undefined })}
        />
      </Field>
      <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
        <Button type="submit">{t("apply")}</Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setDraft({});
            setActorLabel(null);
            setSubjectLabel(null);
            props.onApply({});
          }}
        >
          {t("clear")}
        </Button>
      </div>
    </form>
  );
}

/** Admin → Audit log. */
export function AuditLogPage(props: { search: AuditSearch }) {
  const t = useT(auditMessages);
  const tUsers = useT(usersMessages);
  const me = useMe();
  const navigate = useNavigate();
  const { search } = props;
  const page = search.page ?? 1;
  const zone = me.preferences.timeZone;
  const audit = useAudit({
    category: search.category,
    action: search.action,
    entityType: search.entityType,
    entityId: search.entityId,
    actorId: search.actorId,
    subjectUserId: search.subjectUserId,
    from: search.from ? (dayStartInZone(search.from, zone) ?? undefined) : undefined,
    to: search.to ? (dayStartInZone(search.to, zone, 1) ?? undefined) : undefined,
    page,
    pageSize: PAGE_SIZE,
  });
  const go = (next: AuditSearch) => void navigate({ to: "/admin/audit-log", search: next, replace: true });
  const total = audit.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <Filters key={JSON.stringify(search)} search={search} onApply={go} />
      {audit.isPending ? (
        <LoadingState />
      ) : audit.isError ? (
        <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
      ) : audit.data.items.length === 0 ? (
        <EmptyState icon={<ScrollText />} title={t("emptyTitle")} description={t("emptyText")} />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("time")}</TableHead>
                <TableHead>{t("who")}</TableHead>
                <TableHead>{t("what")}</TableHead>
                <TableHead className="hidden md:table-cell">{t("object")}</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">{t("details")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {audit.data.items.map((entry) => (
                <EntryRow key={entry.id} entry={entry} />
              ))}
            </TableBody>
          </Table>
          <nav className="flex items-center justify-end gap-2" aria-label={t("title")}>
            <span className="text-muted-foreground mr-auto text-sm tabular-nums">
              {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} / {total}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => go({ ...search, page: page - 1 })}
            >
              <ChevronLeft />
              {tUsers("previous")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= pages}
              onClick={() => go({ ...search, page: page + 1 })}
            >
              {tUsers("next")}
              <ChevronRight />
            </Button>
          </nav>
        </>
      )}
    </Page>
  );
}
