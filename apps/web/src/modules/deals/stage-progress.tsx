import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import type { Deal, Pipeline } from "@crm/shared/api/deals";
import { Button } from "@meldgrove/ui/button";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { cn } from "@meldgrove/ui/utils";
import { activityKeys } from "@/modules/activities/api";
import { dealKeys, moveDeal } from "./api";
import { dealMessages } from "./messages";
import { StageDot } from "./stage-badge";

/**
 * The stages of the deal's pipeline as steps; choosing one moves the deal
 * there (with stage history, timeline entry and close date).
 */
export function StageProgress({
  deal,
  pipeline,
  canMove,
}: {
  deal: Deal;
  pipeline: Pipeline;
  canMove: boolean;
}) {
  const t = useT(dealMessages);
  const queryClient = useQueryClient();
  const current = pipeline.stages.findIndex((stage) => stage.id === deal.stageId);
  const closed = deal.stage.kind !== "open";
  const move = useMutation({
    mutationFn: (stageId: string) => moveDeal(deal.id, { stageId, version: deal.version }),
    onSuccess: (moved) => {
      queryClient.setQueryData(dealKeys.detail(deal.id), moved);
      toast.success(t("moved", { title: deal.title, stage: moved.stage.name }));
    },
    onError: (error) => toast.error(t("moveFailed", { title: deal.title, message: errorMessage(error) })),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: dealKeys.all });
      void queryClient.invalidateQueries({ queryKey: activityKeys.timeline("deal", deal.id) });
    },
  });
  return (
    <nav aria-label={t("stageProgress")}>
      <ol className="flex flex-wrap gap-1.5">
        {pipeline.stages.map((stage, index) => {
          const isCurrent = stage.id === deal.stageId;
          const passed = !closed && stage.kind === "open" && index < current;
          const pending = move.isPending && move.variables === stage.id;
          return (
            <li key={stage.id}>
              <Button
                type="button"
                size="sm"
                variant={isCurrent ? "default" : "outline"}
                aria-current={isCurrent ? "step" : undefined}
                disabled={!canMove || move.isPending || isCurrent}
                aria-label={isCurrent || !canMove ? undefined : t("moveToStage", { stage: stage.name })}
                onClick={() => move.mutate(stage.id)}
                className={cn(
                  "disabled:opacity-100",
                  !isCurrent && !canMove && "text-muted-foreground",
                  passed && "border-primary/40",
                )}
              >
                {passed ? <Check aria-hidden className="size-3.5" /> : <StageDot color={stage.color} />}
                {stage.name}
                {isCurrent ? <span className="sr-only">({t("currentStage")})</span> : null}
                {pending ? <span className="sr-only">…</span> : null}
              </Button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
