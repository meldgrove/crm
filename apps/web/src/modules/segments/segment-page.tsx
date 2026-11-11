import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Copy, Pencil, Share2, Trash2, TriangleAlert, UserMinus, Users } from "lucide-react";
import { toast } from "sonner";
import type { SegmentDetail } from "@crm/shared/api/segments";
import { EMPTY_FILTER, type FilterState } from "@crm/shared/filters";
import { levelAtLeast } from "@crm/shared/roles";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useFieldCatalog } from "@/components/records/hooks";
import { RecordPicker, TeamPicker } from "@/components/records/pickers";
import { ShareDialog } from "@/components/records/share-dialog";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, errorMessage } from "@/lib/api";
import { cleanFilter, type Ref } from "@/lib/records";
import {
  useChangeMembers,
  useDeleteSegment,
  useSegment,
  useSegmentMembers,
  useSegmentUsage,
  useSnapshotSegment,
  useUpdateSegment,
} from "./api";
import { ConditionsEditor, ConditionsSummary } from "./components/conditions-editor";
import { Pager, SearchBox } from "./components/pager";
import { SegmentTypeBadge } from "./segments-page";
import { segmentMessages } from "./messages";

export type SegmentSearch = { q?: string; page?: number };

const PAGE_SIZE = 50;
const errorsOf = (messages?: string[]) => messages?.map((message) => ({ message }));

function EditDialog(props: { segment: SegmentDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(segmentMessages);
  const tc = useT(common);
  const ids = useId();
  const update = useUpdateSegment(props.segment.id);
  const [name, setName] = useState(props.segment.name);
  const [description, setDescription] = useState(props.segment.description ?? "");
  const [team, setTeam] = useState<Ref | null>(props.segment.team);
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const canManage = props.segment.access === "manage";
  useEffect(() => {
    if (!props.open) return;
    setName(props.segment.name);
    setDescription(props.segment.description ?? "");
    setTeam(props.segment.team);
    setFields({});
  }, [props.open, props.segment]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setFields({ name: [t("nameRequired")] });
      return;
    }
    try {
      await update.mutateAsync({
        name: name.trim(),
        description: description.trim() || null,
        ...(canManage && (team?.id ?? null) !== (props.segment.team?.id ?? null)
          ? { teamId: team?.id ?? null }
          : {}),
      });
      toast.success(t("saved"));
      props.onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("editTitle")}</DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={fields.name ? true : undefined}>
              <FieldLabel htmlFor={`${ids}-name`}>{t("name")}</FieldLabel>
              <Input
                id={`${ids}-name`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={200}
                aria-invalid={fields.name ? true : undefined}
              />
              <FieldError errors={errorsOf(fields.name)} />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${ids}-description`}>{t("descriptionLabel")}</FieldLabel>
              <Textarea
                id={`${ids}-description`}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={2000}
                rows={3}
              />
            </Field>
            {canManage ? (
              <Field data-invalid={fields.teamId ? true : undefined}>
                <FieldLabel htmlFor={`${ids}-team`}>{t("team")}</FieldLabel>
                <TeamPicker id={`${ids}-team`} value={team} onChange={setTeam} noneLabel={t("noTeam")} />
                <FieldError errors={errorsOf(fields.teamId)} />
              </Field>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={update.isPending}>
              {update.isPending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SnapshotDialog(props: {
  segment: SegmentDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(segmentMessages);
  const tc = useT(common);
  const ids = useId();
  const navigate = useNavigate();
  const snapshot = useSnapshotSegment(props.segment.id);
  const [name, setName] = useState("");
  useEffect(() => {
    if (props.open) setName(`${props.segment.name} (${new Date().toISOString().slice(0, 10)})`);
  }, [props.open, props.segment.name]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const copy = await snapshot.mutateAsync({ name: name.trim() || undefined });
      toast.success(t("snapshotDone"));
      props.onOpenChange(false);
      void navigate({ to: "/segments/$id", params: { id: copy.id } });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("snapshot")}</DialogTitle>
            <DialogDescription>{t("snapshotText")}</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={`${ids}-name`}>{t("snapshotName")}</FieldLabel>
            <Input
              id={`${ids}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={snapshot.isPending}>
              {snapshot.isPending ? <Spinner /> : <Copy />}
              {t("snapshot")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The conditions of a dynamic segment: editable with write access, a summary otherwise. */
function ConditionsCard({ segment, canWrite }: { segment: SegmentDetail; canWrite: boolean }) {
  const t = useT(segmentMessages);
  const catalog = useFieldCatalog("contact");
  const update = useUpdateSegment(segment.id);
  const saved = segment.filters ?? EMPTY_FILTER;
  const [draft, setDraft] = useState<FilterState>(saved);
  useEffect(() => setDraft(segment.filters ?? EMPTY_FILTER), [segment.filters]);
  const clean = cleanFilter(draft, catalog.data?.fields ?? []);
  const dirty = JSON.stringify(clean) !== JSON.stringify(cleanFilter(saved, catalog.data?.fields ?? []));
  const save = async () => {
    try {
      await update.mutateAsync({ filters: clean });
      toast.success(t("conditionsSaved"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("conditions")}</CardTitle>
        <CardDescription>{t("conditionsHint")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {canWrite ? (
          <>
            <ConditionsEditor value={draft} onChange={setDraft} />
            {dirty ? (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                <span className="text-muted-foreground mr-auto text-sm">{t("unsavedConditions")}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(saved)}>
                  {t("resetConditions")}
                </Button>
                <Button type="button" size="sm" disabled={update.isPending} onClick={() => void save()}>
                  {update.isPending ? <Spinner /> : null}
                  {t("saveConditions")}
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <ConditionsSummary value={saved} />
        )}
      </CardContent>
    </Card>
  );
}

function MembersCard(props: {
  segment: SegmentDetail;
  canWrite: boolean;
  search: SegmentSearch;
  onSearch: (patch: SegmentSearch) => void;
}) {
  const { segment } = props;
  const t = useT(segmentMessages);
  const format = useFormatter();
  const ids = useId();
  const page = props.search.page ?? 1;
  const members = useSegmentMembers(segment.id, { q: props.search.q, page, pageSize: PAGE_SIZE });
  const change = useChangeMembers(segment.id);
  const editable = segment.type === "static" && props.canWrite;

  const add = async (ref: Ref | null) => {
    if (!ref) return;
    try {
      const result = await change.mutateAsync({ change: "add", contactIds: [ref.id] });
      if (result.changed > 0) toast.success(t("memberAdded", { name: ref.label }));
      else toast.info(t("alreadyMember", { name: ref.label }));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async (id: string, name: string) => {
    try {
      await change.mutateAsync({ change: "remove", contactIds: [id] });
      toast.success(t("memberRemoved", { name }));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("membersTitle")}</CardTitle>
        <CardDescription aria-live="polite">
          {members.data
            ? members.data.total === 1
              ? t("membersCountOne")
              : t("membersCount", { count: format.number(members.data.total) })
            : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <SearchBox
            value={props.search.q ?? ""}
            placeholder={t("searchMembers")}
            onSearch={(q) => props.onSearch({ q: q || undefined, page: undefined })}
          />
          {editable ? (
            <div className="sm:ml-auto sm:w-72">
              <label htmlFor={`${ids}-add`} className="sr-only">
                {t("addContactLabel")}
              </label>
              <RecordPicker
                id={`${ids}-add`}
                entityType="contact"
                value={null}
                onChange={(ref) => void add(ref)}
                placeholder={t("addContact")}
                disabled={change.isPending}
              />
            </div>
          ) : null}
        </div>
        {members.isPending ? (
          <LoadingState />
        ) : members.isError ? (
          <ErrorState error={members.error} onRetry={() => void members.refetch()} />
        ) : members.data.items.length === 0 ? (
          <EmptyState
            icon={<Users />}
            title={t("noMembers")}
            description={segment.type === "static" ? t("noMembersStatic") : t("noMembersDynamic")}
          />
        ) : (
          <>
            <ul className="divide-y rounded-md border">
              {members.data.items.map((member) => (
                <li key={member.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <Link
                      to="/contacts/$id"
                      params={{ id: member.id }}
                      className="truncate font-medium underline-offset-2 hover:underline"
                    >
                      {member.name}
                    </Link>
                    <span className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
                      <span className="truncate">{member.email ?? t("noEmail")}</span>
                      {member.emailStatus !== "active" ? (
                        <Badge variant="outline">
                          {t(
                            `emailStatus_${member.emailStatus as "unsubscribed" | "bounced" | "complained"}`,
                          )}
                        </Badge>
                      ) : null}
                    </span>
                  </span>
                  {member.addedAt ? (
                    <time
                      className="text-muted-foreground hidden shrink-0 text-xs sm:block"
                      dateTime={member.addedAt}
                      title={`${t("addedAt")}: ${format.dateTime(member.addedAt)}`}
                    >
                      {format.date(member.addedAt)}
                    </time>
                  ) : null}
                  {editable ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("removeMember", { name: member.name })}
                      disabled={change.isPending}
                      onClick={() => void remove(member.id, member.name)}
                    >
                      <UserMinus />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            <Pager
              page={page}
              pageSize={PAGE_SIZE}
              total={members.data.total}
              onPage={(next) => props.onSearch({ page: next > 1 ? next : undefined })}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function UsageCard({ id }: { id: string }) {
  const t = useT(segmentMessages);
  const format = useFormatter();
  const usage = useSegmentUsage(id);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("usage")}</CardTitle>
      </CardHeader>
      <CardContent>
        {usage.isPending ? (
          <LoadingState />
        ) : usage.isError ? (
          <ErrorState error={usage.error} />
        ) : usage.data.mailings.length + usage.data.eventSchedules.length + usage.data.hidden === 0 ? (
          <p className="text-muted-foreground text-sm">{t("usageNone")}</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {usage.data.mailings.map((mailing) => (
              <li key={mailing.id} className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{t("usageMailing")}</span>
                <Link
                  to="/mailings/$id"
                  params={{ id: mailing.id }}
                  className="font-medium underline-offset-2 hover:underline"
                >
                  {mailing.name}
                </Link>
              </li>
            ))}
            {usage.data.eventSchedules.map((schedule) => (
              <li key={schedule.id} className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{t("usageEvent")}</span>
                <Link
                  to="/events/$id"
                  params={{ id: schedule.eventId }}
                  className="font-medium underline-offset-2 hover:underline"
                >
                  {schedule.eventTitle}
                </Link>
                <span>
                  {t(`kind_${schedule.kind as "invitation" | "reminder" | "followup"}`)} ·{" "}
                  {format.dateTime(schedule.scheduledAt)}
                </span>
              </li>
            ))}
            {usage.data.hidden > 0 ? (
              <li className="text-muted-foreground">{t("usageHidden", { count: usage.data.hidden })}</li>
            ) : null}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** /segments/$id: a segment with its conditions, contacts, usage and actions. */
export function SegmentPage(props: { id: string; search: SegmentSearch }) {
  const t = useT(segmentMessages);
  const tc = useT(common);
  const format = useFormatter();
  const navigate = useNavigate();
  const segment = useSegment(props.id);
  const remove = useDeleteSegment();
  const isMember = useHasRole("member");
  const [dialog, setDialog] = useState<"edit" | "share" | "snapshot" | "delete" | null>(null);

  if (segment.isPending) return <LoadingState />;
  if (segment.isError) {
    return (
      <Page>
        {segment.error instanceof ApiError && segment.error.status === 404 ? (
          <EmptyState title={tc("notFound")} description={tc("notFoundText")} />
        ) : (
          <ErrorState error={segment.error} onRetry={() => void segment.refetch()} />
        )}
      </Page>
    );
  }
  const data = segment.data;
  const canWrite = levelAtLeast(data.access, "write");
  const canManage = data.access === "manage";
  const onSearch = (patch: SegmentSearch) =>
    void navigate({
      to: "/segments/$id",
      params: { id: props.id },
      search: (previous: SegmentSearch) => ({ ...previous, ...patch }),
      replace: true,
    });

  return (
    <Page>
      <PageHeader
        title={data.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <SegmentTypeBadge type={data.type} />
            {data.description ? <span>{data.description}</span> : null}
          </span>
        }
        actions={
          <>
            {canWrite ? (
              <Button variant="outline" size="sm" onClick={() => setDialog("edit")}>
                <Pencil />
                {t("edit")}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => setDialog("share")}>
              <Share2 />
              {tc("share")}
            </Button>
            {isMember ? (
              <Button variant="outline" size="sm" onClick={() => setDialog("snapshot")}>
                <Copy />
                {t("snapshot")}
              </Button>
            ) : null}
            {canManage ? (
              <Button
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() => setDialog("delete")}
              >
                <Trash2 />
                {tc("delete")}
              </Button>
            ) : null}
          </>
        }
      />
      {data.filterProblem ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{t("filterProblemTitle")}</AlertTitle>
          <AlertDescription>
            <p>{data.filterProblem}</p>
            <p>{t("filterProblemText")}</p>
          </AlertDescription>
        </Alert>
      ) : null}
      <p className="text-muted-foreground text-sm">
        {t("totalNote", {
          count: format.number(data.memberCount),
          time: data.countedAt ? format.relative(data.countedAt) : "—",
        })}
      </p>
      {data.type === "dynamic" ? <ConditionsCard segment={data} canWrite={canWrite} /> : null}
      <MembersCard segment={data} canWrite={canWrite} search={props.search} onSearch={onSearch} />
      <UsageCard id={data.id} />

      <EditDialog
        segment={data}
        open={dialog === "edit"}
        onOpenChange={(open) => setDialog(open ? "edit" : null)}
      />
      <SnapshotDialog
        segment={data}
        open={dialog === "snapshot"}
        onOpenChange={(open) => setDialog(open ? "snapshot" : null)}
      />
      <ShareDialog
        entityType="segment"
        ids={[data.id]}
        name={data.name}
        open={dialog === "share"}
        onOpenChange={(open) => setDialog(open ? "share" : null)}
        onShared={() => void segment.refetch()}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        title={t("deleteTitle", { name: data.name })}
        description={t("deleteText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          try {
            await remove.mutateAsync(data.id);
            toast.success(t("deleted"));
            void navigate({ to: "/segments" });
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
    </Page>
  );
}
