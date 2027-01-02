import type { DashboardStage } from "@crm/shared/api/dashboard";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@meldgrove/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { lazyPart } from "@/components/lazy-part";
import { homeMessages } from "./messages";

/** With the chart library, so in a file of its own; the table doesn't wait for it. */
const PipelineBars = lazyPart(() => import("./pipeline-bars"), "PipelineBars", {
  loading: <div className="h-56" />,
  optional: true,
});

/**
 * Deals per stage as a bar chart, with the same numbers (and values) in a
 * table below it. The chart is hidden from screen readers: the table is its
 * accessible alternative.
 */
export function PipelineChart({ stages }: { stages: DashboardStage[] }) {
  const t = useT(homeMessages);
  const format = useFormatter();
  return (
    <div className="flex flex-col gap-4">
      <div aria-hidden="true">
        <PipelineBars stages={stages} />
      </div>
      <Table>
        <TableCaption className="sr-only">{t("pipelineChart")}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{t("stage")}</TableHead>
            <TableHead className="text-right">{t("deals")}</TableHead>
            <TableHead className="text-right">{t("value")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {stages.map((stage) => (
            <TableRow key={stage.id}>
              <TableCell className="whitespace-normal">
                {stage.name}
                {stage.kind !== "open" ? (
                  <span className="text-muted-foreground"> ({t(`kind_${stage.kind}`)})</span>
                ) : null}
              </TableCell>
              <TableCell className="text-right tabular-nums">{format.number(stage.count)}</TableCell>
              <TableCell className="text-right whitespace-normal tabular-nums">
                {stage.totals.length === 0
                  ? "—"
                  : stage.totals.map((money) => format.currency(money.total, money.currency)).join(" · ")}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
