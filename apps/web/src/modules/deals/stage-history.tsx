import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import type { HistoryStage } from "@crm/shared/api/deals";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/states";
import { useActorLabel } from "@/components/records/field-value";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { stageHistoryQuery } from "./api";
import { dealMessages } from "./messages";
import { StageBadge } from "./stage-badge";

type T = ReturnType<typeof useT<typeof dealMessages.en>>;

/** "3 d 4 h", "2 h 5 min", "less than a minute". */
export function formatDuration(seconds: number, t: T): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0)
    return [t("days", { count: days }), hours ? t("hours", { count: hours }) : null]
      .filter(Boolean)
      .join(" ");
  if (hours > 0)
    return [t("hours", { count: hours }), minutes ? t("minutes", { count: minutes }) : null]
      .filter(Boolean)
      .join(" ");
  if (minutes > 0) return t("minutes", { count: minutes });
  return t("lessThanMinute");
}

function StageName({ stage }: { stage: HistoryStage }) {
  const t = useT(dealMessages);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <StageBadge stage={stage} />
      {stage.id === null ? (
        <span className="text-muted-foreground text-xs">({t("deletedStage")})</span>
      ) : null}
    </span>
  );
}

/** Every stage the deal entered, newest first, with who moved it and how long it stayed. */
export function StageHistory({ dealId }: { dealId: string }) {
  const t = useT(dealMessages);
  const format = useFormatter();
  const actorLabel = useActorLabel();
  const history = useQuery(stageHistoryQuery(dealId));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("stages")}</CardTitle>
      </CardHeader>
      <CardContent>
        {history.isPending ? (
          <LoadingState />
        ) : history.isError ? (
          <ErrorState error={history.error} onRetry={() => void history.refetch()} />
        ) : history.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noHistory")}</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {history.data.map((entry) => {
              const crossesPipelines =
                entry.from !== null &&
                entry.from.pipelineId !== null &&
                entry.from.pipelineId !== entry.to.pipelineId;
              return (
                <li key={entry.id} className="flex flex-col gap-1 border-l-2 pl-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm">
                    {entry.from ? (
                      <>
                        {crossesPipelines && entry.from.pipelineName ? (
                          <span className="text-muted-foreground">{entry.from.pipelineName}:</span>
                        ) : null}
                        <StageName stage={entry.from} />
                        <ArrowRight aria-hidden className="text-muted-foreground size-3.5" />
                        <span className="sr-only">{t("historyTo")}</span>
                        {crossesPipelines && entry.to.pipelineName ? (
                          <span className="text-muted-foreground">{entry.to.pipelineName}:</span>
                        ) : null}
                        <StageName stage={entry.to} />
                      </>
                    ) : (
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        {t("startedIn")}
                        <StageName stage={entry.to} />
                      </span>
                    )}
                  </div>
                  <p className="text-muted-foreground text-xs">
                    <time dateTime={entry.changedAt}>{format.dateTime(entry.changedAt)}</time>
                    {" · "}
                    {t("byActor", { actor: actorLabel(entry.actor) })}
                    {" · "}
                    {entry.durationSeconds === null
                      ? t("stillThere")
                      : t("timeInStage", { duration: formatDuration(entry.durationSeconds, t) })}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
