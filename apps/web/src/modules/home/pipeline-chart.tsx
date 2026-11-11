import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { DashboardStage } from "@crm/shared/api/dashboard";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { homeMessages } from "./messages";

/**
 * Deals per stage as a bar chart, with the same numbers (and values) in a
 * table below it. The chart is hidden from screen readers: the table is its
 * accessible alternative.
 */
export function PipelineChart({ stages }: { stages: DashboardStage[] }) {
  const t = useT(homeMessages);
  const format = useFormatter();
  const config = { count: { label: t("deals"), color: "var(--chart-1)" } } satisfies ChartConfig;
  const data = stages.map((stage) => ({ name: stage.name, count: stage.count }));
  return (
    <div className="flex flex-col gap-4">
      <div aria-hidden="true">
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          {/* No keyboard layer: hidden content must not take focus; the table is the alternative. */}
          <BarChart data={data} margin={{ left: -16, right: 8 }} accessibilityLayer={false}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="name" tickLine={false} axisLine={false} interval={0} tickMargin={8} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} />
            <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
            <Bar dataKey="count" fill="var(--color-count)" radius={4} />
          </BarChart>
        </ChartContainer>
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
