import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { DashboardStage } from "@crm/shared/api/dashboard";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@meldgrove/ui/chart";
import { useT } from "@/i18n";
import { homeMessages } from "./messages";

/** The bars of `PipelineChart`. */
export function PipelineBars({ stages }: { stages: DashboardStage[] }) {
  const t = useT(homeMessages);
  const config = { count: { label: t("deals"), color: "var(--chart-1)" } } satisfies ChartConfig;
  const data = stages.map((stage) => ({ name: stage.name, count: stage.count }));
  return (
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
  );
}
