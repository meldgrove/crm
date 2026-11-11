import { useEffect, useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { STAGE_KINDS, type Pipeline, type Stage, type StageKind } from "@crm/shared/api/deals";
import { OPTION_COLORS, type OptionColor } from "@crm/shared/custom-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { dealKeys, pipelineKeys } from "./api";
import { pipelineMessages } from "./messages";
import { StageDot } from "./stage-badge";

/** Puts a changed pipeline into the cached pipeline list and refreshes what depends on stages. */
export function useStorePipeline() {
  const queryClient = useQueryClient();
  return (pipeline: Pipeline) => {
    queryClient.setQueryData<Pipeline[]>(pipelineKeys.all, (list) =>
      list?.map((candidate) => (candidate.id === pipeline.id ? pipeline : candidate)),
    );
    void queryClient.invalidateQueries({ queryKey: pipelineKeys.all, refetchType: "none" });
    void queryClient.invalidateQueries({ queryKey: dealKeys.all });
    void queryClient.invalidateQueries({ queryKey: ["metadata", "deal"] });
  };
}

type Draft = { name: string; kind: StageKind; probability: string; color: OptionColor };

const draftOf = (stage: Stage): Draft => ({
  name: stage.name,
  kind: stage.kind,
  probability: stage.probability === null ? "" : String(stage.probability),
  color: stage.color,
});

/** The PATCH body of a stage row: only what changed. */
export function stagePatch(stage: Stage, draft: Draft): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (draft.name.trim() !== stage.name) patch.name = draft.name.trim();
  if (draft.kind !== stage.kind) patch.kind = draft.kind;
  const probability = draft.probability.trim() === "" ? null : Number(draft.probability);
  if (probability !== stage.probability) patch.probability = probability;
  if (draft.color !== stage.color) patch.color = draft.color;
  return patch;
}

function StageRow({
  stage,
  lastOpen,
  onSaved,
  onDelete,
}: {
  stage: Stage;
  /** The pipeline's only open stage: it stays open and can't be deleted. */
  lastOpen: boolean;
  onSaved: (pipeline: Pipeline) => void;
  onDelete: (stage: Stage) => void;
}) {
  const t = useT(pipelineMessages);
  const id = useId();
  const [draft, setDraft] = useState<Draft>(() => draftOf(stage));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({
      id: stage.id,
    });
  useEffect(() => setDraft(draftOf(stage)), [stage]);

  const deals = stage.dealCount ?? 0;
  const patch = stagePatch(stage, draft);
  const dirty = Object.keys(patch).length > 0;
  const kindLocked = deals > 0 || lastOpen;
  const deleteBlocked = deals > 0 || lastOpen;
  const reason =
    deals === 1
      ? t("stageHasDealsOne")
      : deals > 1
        ? t("stageHasDeals", { count: deals })
        : lastOpen
          ? t("lastOpenStage")
          : null;
  const probabilityValid =
    draft.probability.trim() === "" || /^(100|[1-9]?\d)$/.test(draft.probability.trim());

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.name.trim()) {
      setError(t("nameRequired"));
      return;
    }
    if (!probabilityValid) return;
    setPending(true);
    setError(null);
    try {
      onSaved(await api.patch<Pipeline>(`/stages/${stage.id}`, patch));
      toast.success(t("stageSaved"));
    } catch (failure) {
      setError(errorMessage(failure));
      toast.error(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("bg-card rounded-md border p-3", isDragging && "relative z-10 shadow-md")}
    >
      <form onSubmit={(event) => void save(event)} className="flex flex-col gap-2">
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-2 md:grid-cols-[auto_minmax(0,1fr)_9rem_7rem_9rem_auto]">
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={t("reorderStage", { name: stage.name })}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring mb-1.5 cursor-grab touch-none rounded p-1 focus-visible:ring-2 focus-visible:outline-none"
          >
            <GripVertical className="size-4" />
          </button>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`${id}-name`} className="text-muted-foreground text-xs">
              {t("stageName")}
            </Label>
            <Input
              id={`${id}-name`}
              value={draft.name}
              maxLength={100}
              aria-invalid={error && !draft.name.trim() ? true : undefined}
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            />
          </div>
          <div className="col-span-2 flex flex-col gap-1 md:col-span-1">
            <Label htmlFor={`${id}-kind`} className="text-muted-foreground text-xs">
              {t("kind")}
            </Label>
            <Select
              value={draft.kind}
              disabled={kindLocked}
              onValueChange={(kind) => setDraft((current) => ({ ...current, kind: kind as StageKind }))}
            >
              <SelectTrigger
                id={`${id}-kind`}
                className="w-full"
                aria-describedby={kindLocked ? `${id}-reason` : undefined}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STAGE_KINDS.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {t(`kind_${kind}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-probability`} className="text-muted-foreground text-xs">
              {t("probability")}
            </Label>
            <Input
              id={`${id}-probability`}
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              step={1}
              value={draft.probability}
              aria-invalid={probabilityValid ? undefined : true}
              onChange={(event) => setDraft((current) => ({ ...current, probability: event.target.value }))}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-color`} className="text-muted-foreground text-xs">
              {t("color")}
            </Label>
            <Select
              value={draft.color}
              onValueChange={(color) => setDraft((current) => ({ ...current, color: color as OptionColor }))}
            >
              <SelectTrigger id={`${id}-color`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OPTION_COLORS.map((color) => (
                  <SelectItem key={color} value={color}>
                    <StageDot color={color} />
                    {t(`color_${color}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2 flex justify-end gap-1 md:col-span-1">
            <Button
              type="submit"
              size="sm"
              disabled={!dirty || pending || !probabilityValid}
              aria-label={t("saveStage", { name: stage.name })}
            >
              {pending ? <Spinner /> : <Save />}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={deleteBlocked}
              aria-label={t("deleteStage", { name: stage.name })}
              aria-describedby={deleteBlocked ? `${id}-reason` : undefined}
              onClick={() => onDelete(stage)}
            >
              <Trash2 />
            </Button>
          </div>
        </div>
        {reason ? (
          <p id={`${id}-reason`} className="text-muted-foreground text-xs">
            {reason}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </form>
    </li>
  );
}

/**
 * The stages of a pipeline: rename, kind, probability and color per stage,
 * reorder by drag and drop (keyboard too), add and delete within the rules
 * the server enforces (one open stage stays; stages with deals stay).
 */
export function StageEditor({ pipeline }: { pipeline: Pipeline }) {
  const t = useT(pipelineMessages);
  const store = useStorePipeline();
  const newId = useId();
  const [stages, setStages] = useState(pipeline.stages);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Stage | null>(null);
  useEffect(() => setStages(pipeline.stages), [pipeline.stages]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const openStages = stages.filter((stage) => stage.kind === "open");

  const nameOf = (id: UniqueIdentifier) => stages.find((stage) => stage.id === id)?.name ?? "";
  const positionOf = (id: UniqueIdentifier | undefined) => stages.findIndex((stage) => stage.id === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      t("dndPickedUp", { name: nameOf(active.id), position: positionOf(active.id), count: stages.length }),
    onDragOver: ({ active, over }) =>
      t("dndOver", {
        name: nameOf(active.id),
        position: positionOf(over?.id ?? active.id),
        count: stages.length,
      }),
    onDragEnd: ({ active, over }) =>
      t("dndDropped", {
        name: nameOf(active.id),
        position: positionOf(over?.id ?? active.id),
        count: stages.length,
      }),
    onDragCancel: ({ active }) => t("dndCancelled", { name: nameOf(active.id) }),
  };

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const before = stages;
    const next = arrayMove(
      stages,
      stages.findIndex((stage) => stage.id === active.id),
      stages.findIndex((stage) => stage.id === over.id),
    );
    setStages(next);
    try {
      store(
        await api.put<Pipeline>(`/pipelines/${pipeline.id}/stages/order`, {
          ids: next.map((stage) => stage.id),
        }),
      );
      toast.success(t("orderSaved"));
    } catch (error) {
      setStages(before);
      toast.error(errorMessage(error));
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      toast.error(t("nameRequired"));
      document.getElementById(newId)?.focus();
      return;
    }
    setAdding(true);
    try {
      store(await api.post<Pipeline>(`/pipelines/${pipeline.id}/stages`, { name: name.trim() }));
      setName("");
      toast.success(t("stageAdded"));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setAdding(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      store(await api.delete<Pipeline>(`/stages/${deleting.id}`));
      toast.success(t("stageDeleted"));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={(event) => void onDragEnd(event)}
        accessibility={{ announcements, screenReaderInstructions: { draggable: t("dndInstructions") } }}
      >
        <SortableContext items={stages.map((stage) => stage.id)} strategy={verticalListSortingStrategy}>
          <ol className="flex flex-col gap-2" aria-label={t("stagesOf", { name: pipeline.name })}>
            {stages.map((stage) => (
              <StageRow
                key={stage.id}
                stage={stage}
                lastOpen={stage.kind === "open" && openStages.length === 1}
                onSaved={store}
                onDelete={setDeleting}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <form onSubmit={(event) => void add(event)} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Label htmlFor={newId} className="text-muted-foreground text-xs">
            {t("newStageName")}
          </Label>
          <Input id={newId} value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
        </div>
        <Button type="submit" variant="outline" disabled={adding}>
          {adding ? <Spinner /> : <Plus />}
          {t("addStage")}
        </Button>
      </form>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("deleteStageTitle", { name: deleting?.name ?? "" })}
        description={t("deleteStageText")}
        confirmLabel={t("deleteStage", { name: deleting?.name ?? "" })}
        destructive
        onConfirm={remove}
      />
    </div>
  );
}
