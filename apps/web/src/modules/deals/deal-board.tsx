import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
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
import { CalendarDays, GripVertical, MoreHorizontal, UserRound } from "lucide-react";
import { toast } from "sonner";
import type { BoardColumn, Deal, DealBoard, DealCard, Pipeline } from "@crm/shared/api/deals";
import { levelAtLeast } from "@crm/shared/roles";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Spinner } from "@meldgrove/ui/spinner";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter, useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { cn } from "@meldgrove/ui/utils";
import { activityKeys } from "@/modules/activities/api";
import { boardQuery, dealKeys, fetchStagePage, moveDeal } from "./api";
import { appendPage, applyMove, applyMovedDeal, dropTarget, findCard } from "./board-state";
import { dealMessages } from "./messages";
import { StageDot } from "./stage-badge";

export type BoardMoveInput = { card: DealCard; stageId: string; afterId: string | null };

/**
 * Moves a card on the board: the cached board changes at once and goes back
 * (with a toast) when the server refuses the move.
 */
export function useBoardMove(key: QueryKey) {
  const t = useT(dealMessages);
  const queryClient = useQueryClient();
  return useMutation({
    // Moves run one after another, each with the card's latest version, so
    // moving the same card twice quickly doesn't conflict with itself.
    scope: { id: "deal-board-move" },
    mutationFn: ({ card, stageId, afterId }: BoardMoveInput) => {
      const board = queryClient.getQueryData<DealBoard>(key);
      const version = (board && findCard(board, card.id)?.version) ?? card.version;
      return moveDeal(card.id, { stageId, afterId, version });
    },
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<DealBoard>(key);
      if (previous) {
        queryClient.setQueryData<DealBoard>(
          key,
          applyMove(previous, input.card.id, input.stageId, input.afterId),
        );
      }
      return { previous };
    },
    onError: (error, input, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
      toast.error(t("moveFailed", { title: input.card.title, message: errorMessage(error) }));
      // The restored board may hold an outdated version (409): load it again for the next move.
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onSuccess: (deal: Deal) => {
      queryClient.setQueryData<DealBoard>(key, (board) => (board ? applyMovedDeal(board, deal) : board));
      queryClient.setQueryData(dealKeys.detail(deal.id), deal);
    },
    onSettled: (_deal, _error, input) => {
      // Other boards and lists refresh when shown; this one keeps its loaded pages.
      void queryClient.invalidateQueries({ queryKey: dealKeys.all, refetchType: "none" });
      void queryClient.invalidateQueries({ queryKey: activityKeys.timeline("deal", input.card.id) });
    },
  });
}

function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

type CardProps = {
  card: DealCard;
  pipeline: Pipeline;
  canMove: boolean;
  onMove?: (stageId: string) => void;
  handle?: ReactNode;
  overlay?: boolean;
};

/** What a board card shows: title, organization, amount, owner and expected close date. */
function CardBody({ card, pipeline, canMove, onMove, handle, overlay }: CardProps) {
  const t = useT(dealMessages);
  const format = useFormatter();
  const me = useMe();
  const titleId = useId();
  const stage = pipeline.stages.find((candidate) => candidate.id === card.stageId);
  const overdue =
    stage?.kind === "open" &&
    !!card.expectedCloseDate &&
    card.expectedCloseDate < todayIn(me.preferences.timeZone);
  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "bg-card rounded-md border p-2.5 text-sm shadow-xs",
        overlay && "shadow-lg ring-2 ring-ring/40",
      )}
    >
      <div className="flex items-start gap-1">
        {handle}
        <div className="min-w-0 flex-1 pt-0.5">
          <Link
            to="/deals/$id"
            params={{ id: card.id }}
            id={titleId}
            className="font-medium break-words underline-offset-4 hover:underline"
          >
            {card.title}
          </Link>
          {card.organization ? (
            <p className="text-muted-foreground truncate text-xs">{card.organization.label}</p>
          ) : null}
        </div>
        {canMove && onMove ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="-mt-0.5 -mr-1 shrink-0"
                aria-label={t("moveMenu", { title: card.title })}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("moveTo")}</DropdownMenuLabel>
              {pipeline.stages
                .filter((candidate) => candidate.id !== card.stageId)
                .map((candidate) => (
                  <DropdownMenuItem key={candidate.id} onSelect={() => onMove(candidate.id)}>
                    <StageDot color={candidate.color} />
                    {candidate.name}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {card.amount !== null ? (
          <span className="text-foreground font-medium tabular-nums">
            {format.currency(card.amount, card.currency)}
          </span>
        ) : null}
        <span className="inline-flex min-w-0 items-center gap-1">
          <UserRound className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{card.owner?.label ?? t("noOwner")}</span>
        </span>
        {card.expectedCloseDate ? (
          <span className={cn("inline-flex items-center gap-1", overdue && "text-destructive")}>
            <CalendarDays className="size-3 shrink-0" aria-hidden />
            {t("expected", { date: format.date(card.expectedCloseDate) })}
            {overdue ? <span className="sr-only">({t("overdue")})</span> : null}
          </span>
        ) : null}
      </div>
    </article>
  );
}

function SortableCard(props: Omit<CardProps, "handle" | "overlay">) {
  const t = useT(dealMessages);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({
      id: props.card.id,
      disabled: !props.canMove,
    });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "opacity-40")}
    >
      <CardBody
        {...props}
        handle={
          props.canMove ? (
            <button
              type="button"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              aria-label={t("moveHandle", { title: props.card.title })}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -ml-1 shrink-0 cursor-grab touch-none rounded p-1 focus-visible:ring-2 focus-visible:outline-none"
            >
              <GripVertical className="size-4" />
            </button>
          ) : null
        }
      />
    </li>
  );
}

function Column({
  column,
  ids,
  cards,
  pipeline,
  canMove,
  onMove,
  onMore,
  loadingMore,
}: {
  column: BoardColumn;
  ids: string[];
  cards: Map<string, DealCard>;
  pipeline: Pipeline;
  canMove: (card: DealCard) => boolean;
  onMove: (card: DealCard, stageId: string) => void;
  onMore: () => void;
  loadingMore: boolean;
}) {
  const t = useT(dealMessages);
  const format = useFormatter();
  const headingId = useId();
  const { setNodeRef, isOver } = useDroppable({ id: column.stage.id });
  const totals = column.totals.map((entry) => format.currency(entry.amount, entry.currency)).join(" · ");
  const weighted = column.weightedTotals
    .map((entry) => format.currency(entry.amount, entry.currency))
    .join(" · ");
  return (
    <section
      aria-labelledby={headingId}
      className="bg-muted/40 flex max-h-[calc(100dvh-14rem)] min-h-48 w-72 shrink-0 flex-col rounded-lg border"
    >
      <header className="flex flex-col gap-1 border-b p-3">
        <div className="flex items-center gap-2">
          <StageDot color={column.stage.color} />
          <h2 id={headingId} className="min-w-0 truncate text-sm font-semibold">
            {column.stage.name}
          </h2>
          <Badge variant="secondary" className="ml-auto tabular-nums">
            <span aria-hidden>{format.number(column.count)}</span>
            <span className="sr-only">
              {column.count === 1 ? t("dealCountOne") : t("dealCount", { count: column.count })}
            </span>
          </Badge>
        </div>
        <p className="text-muted-foreground text-xs tabular-nums">{totals || t("noAmounts")}</p>
        {column.stage.kind === "open" && weighted ? (
          <p className="text-muted-foreground text-xs tabular-nums">{t("weighted", { amount: weighted })}</p>
        ) : null}
      </header>
      <SortableContext id={column.stage.id} items={ids} strategy={verticalListSortingStrategy}>
        <ol
          ref={setNodeRef}
          className={cn(
            "flex min-h-20 flex-1 flex-col gap-2 overflow-y-auto p-2 transition-colors",
            isOver && "bg-accent/60",
          )}
        >
          {ids.length === 0 ? (
            <li className="text-muted-foreground py-6 text-center text-xs">{t("emptyColumn")}</li>
          ) : null}
          {ids.map((id) => {
            const card = cards.get(id);
            if (!card) return null;
            return (
              <SortableCard
                key={id}
                card={card}
                pipeline={pipeline}
                canMove={canMove(card)}
                onMove={(stageId) => onMove(card, stageId)}
              />
            );
          })}
        </ol>
      </SortableContext>
      {column.nextCursor ? (
        <div className="border-t p-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full"
            disabled={loadingMore}
            onClick={onMore}
          >
            {loadingMore ? <Spinner /> : null}
            {t("showMore")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

const asId = (id: UniqueIdentifier) => String(id);

type BoardLayout = { order: string[]; ids: Record<string, string[]> };

/**
 * Arrow keys while a card is picked up: Left and Right go to the previous and
 * next column (stage order), Up and Down move within the column. Finding the
 * next column by stage order is reliable where the generic geometric search
 * is not.
 */
function boardKeyboardCoordinates(layout: { current: BoardLayout }): KeyboardCoordinateGetter {
  return (event, args) => {
    const step = event.code === "ArrowRight" ? 1 : event.code === "ArrowLeft" ? -1 : 0;
    if (step === 0) return sortableKeyboardCoordinates(event, args);
    const { active, collisionRect, droppableRects, over } = args.context;
    if (!active || !collisionRect) return undefined;
    const { order, ids } = layout.current;
    const reference = asId(over?.id ?? active.id);
    const current = reference in ids ? reference : order.find((stageId) => ids[stageId]?.includes(reference));
    const target = current ? order[order.indexOf(current) + step] : undefined;
    const rect = target ? droppableRects.get(target) : undefined;
    if (!rect) return undefined;
    event.preventDefault();
    // The top of the target column, where it is closer than any of its cards.
    return { x: rect.left + (rect.width - collisionRect.width) / 2, y: rect.top };
  };
}

/**
 * The board of one pipeline: a column per stage with its count and totals,
 * cards that move by drag and drop (pointer or keyboard, announced to
 * screen readers) or through each card's "Move to" menu, and "Show more"
 * for long columns.
 */
export function DealBoardView({ pipeline, q, filter }: { pipeline: Pipeline; q: string; filter: string }) {
  const t = useT(dealMessages);
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const options = boardQuery(pipeline.id, q, filter);
  const board = useQuery(options);
  const move = useBoardMove(options.queryKey);
  const [dragIds, setDragIds] = useState<Record<string, string[]> | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const layout = useRef<BoardLayout>({ order: [], ids: {} });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: boardKeyboardCoordinates(layout) }),
  );

  const columns = useMemo(() => board.data?.columns ?? [], [board.data]);
  const cards = useMemo(
    () => new Map(columns.flatMap((column) => column.deals.map((card) => [card.id, card] as const))),
    [columns],
  );
  const baseIds = useMemo(
    () => Object.fromEntries(columns.map((column) => [column.stage.id, column.deals.map((card) => card.id)])),
    [columns],
  );
  const ids = dragIds ?? baseIds;
  layout.current = { order: columns.map((column) => column.stage.id), ids };

  if (board.isPending) return <LoadingState />;
  if (board.isError) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;

  const canMove = (card: DealCard) => isMember && levelAtLeast(card.access, "write");
  const containerOf = (map: Record<string, string[]>, id: string) =>
    id in map ? id : Object.keys(map).find((stageId) => map[stageId]!.includes(id));
  const stageName = (stageId: string | undefined) =>
    columns.find((column) => column.stage.id === stageId)?.stage.name ?? "";
  const placeOf = (map: Record<string, string[]>, id: string) => {
    const stageId = containerOf(map, id);
    const list = stageId ? map[stageId]! : [];
    const index = list.indexOf(id);
    return {
      stage: stageName(stageId),
      position: index >= 0 ? index + 1 : list.length + 1,
      count: list.length,
    };
  };
  const titleOf = (id: UniqueIdentifier) => cards.get(asId(id))?.title ?? "";

  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      t("dndPickedUp", { title: titleOf(active.id), ...placeOf(baseIds, asId(active.id)) }),
    onDragOver: ({ active, over }) =>
      over
        ? t("dndOver", { title: titleOf(active.id), ...placeOf(ids, asId(over.id)) })
        : t("dndNotOver", { title: titleOf(active.id) }),
    onDragEnd: ({ active, over }) =>
      over
        ? t("dndDropped", { title: titleOf(active.id), ...placeOf(ids, asId(active.id)) })
        : t("dndCancelled", { title: titleOf(active.id), stage: placeOf(baseIds, asId(active.id)).stage }),
    onDragCancel: ({ active }) =>
      t("dndCancelled", { title: titleOf(active.id), stage: placeOf(baseIds, asId(active.id)).stage }),
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    setActiveId(asId(active.id));
    setDragIds(baseIds);
  };

  // Moving over another column takes the card there, so the column makes room for it.
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    setDragIds((current) => {
      if (!current) return current;
      const id = asId(active.id);
      const from = containerOf(current, id);
      const to = containerOf(current, asId(over.id));
      if (!from || !to || from === to) return current;
      const target = current[to]!.filter((candidate) => candidate !== id);
      const overIndex = target.indexOf(asId(over.id));
      target.splice(overIndex >= 0 ? overIndex : target.length, 0, id);
      return { ...current, [from]: current[from]!.filter((candidate) => candidate !== id), [to]: target };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const current = dragIds;
    setDragIds(null);
    setActiveId(null);
    const id = asId(active.id);
    const card = cards.get(id);
    if (!over || !current || !card) return;
    const stageId = containerOf(current, id);
    if (!stageId) return;
    let list = current[stageId]!;
    const overId = asId(over.id);
    if (list.includes(overId) && overId !== id) {
      list = arrayMove(list, list.indexOf(id), list.indexOf(overId));
    }
    const column = columns.find((candidate) => candidate.stage.id === stageId);
    const sameStage = stageId === card.stageId;
    if (sameStage && column?.stage.kind !== "open") return;
    if (sameStage && list.indexOf(id) === baseIds[stageId]!.indexOf(id)) return;
    const target = dropTarget({ ...current, [stageId]: list }, id);
    if (target) move.mutate({ card, ...target });
  };

  const moveByMenu = (card: DealCard, stageId: string) =>
    move.mutate(
      { card, stageId, afterId: null },
      { onSuccess: () => toast.success(t("moved", { title: card.title, stage: stageName(stageId) })) },
    );

  const loadMore = async (column: BoardColumn) => {
    if (!column.nextCursor) return;
    setLoadingStage(column.stage.id);
    try {
      const page = await fetchStagePage(column.stage.id, column.nextCursor, q, filter);
      queryClient.setQueryData<DealBoard>(options.queryKey, (old) =>
        old ? appendPage(old, column.stage.id, page) : old,
      );
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoadingStage(null);
    }
  };

  const active = activeId ? cards.get(activeId) : undefined;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setDragIds(null);
        setActiveId(null);
      }}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t("dndInstructions") } }}
    >
      {/* `relative` keeps visually hidden text of off-screen columns inside the scroll area. */}
      <div
        role="region"
        aria-label={t("boardLabel", { pipeline: pipeline.name })}
        tabIndex={0}
        className="focus-visible:ring-ring relative -mx-4 overflow-x-auto px-4 pb-3 focus-visible:ring-2 focus-visible:outline-none md:-mx-6 md:px-6"
      >
        <div className="flex items-start gap-3">
          {columns.map((column) => (
            <Column
              key={column.stage.id}
              column={column}
              ids={ids[column.stage.id] ?? []}
              cards={cards}
              pipeline={pipeline}
              canMove={canMove}
              onMove={moveByMenu}
              onMore={() => void loadMore(column)}
              loadingMore={loadingStage === column.stage.id}
            />
          ))}
        </div>
      </div>
      <DragOverlay>
        {active ? <CardBody card={active} pipeline={pipeline} canMove={false} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}
