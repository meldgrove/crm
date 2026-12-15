import { useEffect, useId, useState, type FormEvent } from "react";
import { createRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Workflow } from "lucide-react";
import { toast } from "sonner";
import type { Pipeline } from "@crm/shared/api/deals";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Label } from "@meldgrove/ui/label";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { Textarea } from "@meldgrove/ui/textarea";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { requireAdminPage } from "@/modules/admin/guard";
import { dealKeys, pipelineKeys, pipelinesQuery } from "./api";
import { pipelineMessages } from "./messages";
import { StageEditor, useStorePipeline } from "./stage-editor";

/** Creates a pipeline (with starter stages) or edits its name and description. */
function PipelineDialog({
  pipeline,
  open,
  onOpenChange,
}: {
  pipeline?: Pipeline;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(pipelineMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const store = useStorePipeline();
  const id = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(pipeline?.name ?? "");
    setDescription(pipeline?.description ?? "");
    setError(null);
  }, [open, pipeline]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError(t("nameRequired"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      if (pipeline) {
        store(
          await api.patch<Pipeline>(`/pipelines/${pipeline.id}`, {
            name: name.trim(),
            description: description.trim() || null,
          }),
        );
        toast.success(t("saved"));
      } else {
        await api.post<Pipeline>("/pipelines", {
          name: name.trim(),
          description: description.trim() || null,
          stages: [
            { name: t("defaultStageQualified"), probability: 20, color: "blue" },
            { name: t("defaultStageProposal"), probability: 60, color: "amber" },
            { name: t("defaultStageWon"), kind: "won", probability: 100, color: "green" },
            { name: t("defaultStageLost"), kind: "lost", probability: 0, color: "red" },
          ],
        });
        await queryClient.invalidateQueries({ queryKey: pipelineKeys.all });
        void queryClient.invalidateQueries({ queryKey: ["metadata", "deal"] });
        toast.success(t("created"));
      }
      onOpenChange(false);
    } catch (failure) {
      const message =
        failure instanceof ApiError && failure.fields?.name
          ? failure.fields.name.join(" ")
          : errorMessage(failure);
      setError(message);
      toast.error(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>
              {pipeline ? t("editPipeline", { name: pipeline.name }) : t("newPipeline")}
            </DialogTitle>
            {pipeline ? null : <DialogDescription>{t("defaultStagesHint")}</DialogDescription>}
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!error}>
              <FieldLabel htmlFor={`${id}-name`}>{t("name")}</FieldLabel>
              <Input
                id={`${id}-name`}
                value={name}
                maxLength={200}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(event) => setName(event.target.value)}
              />
              {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-description`}>{t("descriptionLabel")}</FieldLabel>
              <Textarea
                id={`${id}-description`}
                rows={3}
                maxLength={2000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Spinner /> : null}
              {pipeline ? tc("save") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PipelineCard({
  pipeline,
  index,
  count,
  onMove,
  onEdit,
  onDelete,
}: {
  pipeline: Pipeline;
  index: number;
  count: number;
  onMove: (pipeline: Pipeline, offset: -1 | 1) => void;
  onEdit: (pipeline: Pipeline) => void;
  onDelete: (pipeline: Pipeline) => void;
}) {
  const t = useT(pipelineMessages);
  const format = useFormatter();
  const store = useStorePipeline();
  const switchId = useId();
  const reasonId = useId();
  const headingId = useId();
  const [saving, setSaving] = useState(false);
  const deals = pipeline.dealCount ?? 0;

  const setActive = async (isActive: boolean) => {
    setSaving(true);
    try {
      store(await api.patch<Pipeline>(`/pipelines/${pipeline.id}`, { isActive }));
      toast.success(t("saved"));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle id={headingId} className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{pipeline.name}</span>
          {pipeline.isActive ? null : <Badge variant="outline">{t("inactive")}</Badge>}
          <Badge variant="secondary" className="tabular-nums">
            {deals === 1 ? t("dealCountOne") : t("dealCount", { count: format.number(deals) })}
          </Badge>
        </CardTitle>
        {pipeline.description ? <CardDescription>{pipeline.description}</CardDescription> : null}
        <CardAction className="flex flex-wrap gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={index === 0}
            aria-label={t("moveUp", { name: pipeline.name })}
            onClick={() => onMove(pipeline, -1)}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={index === count - 1}
            aria-label={t("moveDown", { name: pipeline.name })}
            onClick={() => onMove(pipeline, 1)}
          >
            <ArrowDown />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("editPipeline", { name: pipeline.name })}
            onClick={() => onEdit(pipeline)}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={deals > 0}
            aria-label={t("deletePipeline", { name: pipeline.name })}
            aria-describedby={deals > 0 ? reasonId : undefined}
            onClick={() => onDelete(pipeline)}
          >
            <Trash2 />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start gap-3">
          <Switch
            id={switchId}
            checked={pipeline.isActive}
            disabled={saving}
            aria-describedby={`${switchId}-hint`}
            onCheckedChange={(checked) => void setActive(checked)}
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label htmlFor={switchId}>{t("active")}</Label>
            <p id={`${switchId}-hint`} className="text-muted-foreground text-xs">
              {t("activeHint")}
            </p>
          </div>
        </div>
        {deals > 0 ? (
          <p id={reasonId} className="text-muted-foreground text-xs">
            {deals === 1 ? t("hasDealsOne") : t("hasDeals", { count: format.number(deals) })}
          </p>
        ) : null}
        <section aria-label={t("stagesOf", { name: pipeline.name })} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("stages")}</h3>
          <StageEditor pipeline={pipeline} />
        </section>
      </CardContent>
    </Card>
  );
}

/** Administration → Pipelines: pipelines in order, their stages, and the rules for deleting them. */
export function PipelinesPage() {
  const t = useT(pipelineMessages);
  const queryClient = useQueryClient();
  const pipelines = useQuery(pipelinesQuery);
  const [editing, setEditing] = useState<Pipeline | "new" | null>(null);
  const [deleting, setDeleting] = useState<Pipeline | null>(null);

  const move = async (pipeline: Pipeline, offset: -1 | 1) => {
    const list = pipelines.data ?? [];
    const index = list.findIndex((candidate) => candidate.id === pipeline.id);
    const ids = list.map((candidate) => candidate.id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    try {
      const result = await api.put<{ items: Pipeline[] }>("/pipelines/order", { ids });
      queryClient.setQueryData(pipelineKeys.all, result.items);
      void queryClient.invalidateQueries({ queryKey: ["metadata", "deal"] });
      toast.success(t("saved"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      await api.delete(`/pipelines/${deleting.id}`);
      queryClient.setQueryData<Pipeline[]>(pipelineKeys.all, (list) =>
        list?.filter((candidate) => candidate.id !== deleting.id),
      );
      void queryClient.invalidateQueries({ queryKey: dealKeys.all });
      void queryClient.invalidateQueries({ queryKey: ["metadata", "deal"] });
      toast.success(t("deleted"));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  const newButton = (
    <Button type="button" size="sm" onClick={() => setEditing("new")}>
      <Plus />
      {t("newPipeline")}
    </Button>
  );

  return (
    <Page className="max-w-5xl">
      <PageHeader title={t("title")} description={t("description")} actions={newButton} />
      {pipelines.isPending ? (
        <LoadingState />
      ) : loadFailed(pipelines) ? (
        <ErrorState error={pipelines.error} onRetry={() => void pipelines.refetch()} />
      ) : pipelines.data.length === 0 ? (
        <EmptyState
          title={t("noPipelines")}
          description={t("noPipelinesText")}
          icon={<Workflow />}
          action={newButton}
        />
      ) : (
        <div className="flex flex-col gap-6">
          {pipelines.data.map((pipeline, index) => (
            <PipelineCard
              key={pipeline.id}
              pipeline={pipeline}
              index={index}
              count={pipelines.data.length}
              onMove={(target, offset) => void move(target, offset)}
              onEdit={setEditing}
              onDelete={setDeleting}
            />
          ))}
        </div>
      )}
      <PipelineDialog
        pipeline={editing === "new" || editing === null ? undefined : editing}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("deleteTitle", { name: deleting?.name ?? "" })}
        description={t("deleteText")}
        confirmLabel={t("deletePipeline", { name: deleting?.name ?? "" })}
        destructive
        onConfirm={remove}
      />
    </Page>
  );
}

export const pipelinesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/pipelines",
  beforeLoad: requireAdminPage,
  component: PipelinesPage,
});
