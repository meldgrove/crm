import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { Event } from "@crm/shared/api/events";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { ErrorState, LoadingState } from "@/components/states";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { reportQuery } from "../api";
import { eventMessages } from "../messages";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="gap-2 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {hint ? <CardContent className="text-muted-foreground px-4 text-xs">{hint}</CardContent> : null}
    </Card>
  );
}

/**
 * Registration numbers of an event: tiles per status, places, attendance,
 * invitation answers, and registrations per day as a bar chart with the
 * same numbers in a table (the chart is hidden from screen readers).
 */
export function ReportTab({ event }: { event: Event }) {
  const t = useT(eventMessages);
  const format = useFormatter();
  const report = useQuery(reportQuery(event.id));
  if (report.isPending) return <LoadingState />;
  if (report.isError) return <ErrorState error={report.error} onRetry={() => void report.refetch()} />;
  const data = report.data;
  const config = { count: { label: t("count"), color: "var(--chart-1)" } } satisfies ChartConfig;
  const days = data.registrationsPerDay.map((day) => ({ ...day, label: format.date(day.date) }));
  const statuses = ["registered", "attended", "waitlisted", "no_show", "cancelled", "pending"] as const;

  return (
    <div className="flex flex-col gap-6">
      <p className="text-muted-foreground text-sm">{t("reportNote")}</p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label={t("placesTaken")}
          value={
            data.capacity !== null
              ? `${format.number(data.placesTaken)} / ${format.number(data.capacity)}`
              : format.number(data.placesTaken)
          }
        />
        <Stat
          label={t("attendanceRate")}
          value={
            data.attendanceRate === null
              ? "—"
              : t("percent", { value: format.number(data.attendanceRate * 100, 0) })
          }
          hint={t("attendanceHint")}
        />
        {statuses.map((status) => (
          <Stat key={status} label={t(`reg_${status}`)} value={format.number(data.counts[status])} />
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("perDay")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {days.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("perDayEmpty")}</p>
          ) : (
            <>
              {/* Hidden from assistive technology (the table below has the numbers), so not focusable either. */}
              <div aria-hidden="true">
                <ChartContainer config={config} className="aspect-auto h-56 w-full">
                  <BarChart data={days} margin={{ left: -16, right: 8 }} accessibilityLayer={false}>
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} />
                    <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
                    <Bar dataKey="count" fill="var(--color-count)" radius={[4, 4, 0, 0]} maxBarSize={32} />
                  </BarChart>
                </ChartContainer>
              </div>
              <details>
                <summary className="text-muted-foreground cursor-pointer text-sm">{t("showTable")}</summary>
                <Table>
                  <TableCaption className="sr-only">{t("perDay")}</TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("day")}</TableHead>
                      <TableHead className="text-right">{t("count")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {days.map((day) => (
                      <TableRow key={day.date}>
                        <TableCell>{day.label}</TableCell>
                        <TableCell className="text-right tabular-nums">{format.number(day.count)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </details>
            </>
          )}
        </CardContent>
      </Card>
      {data.counts.invited > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("rsvpBreakdown")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(["accepted", "declined", "maybe", "none"] as const).map((answer) => (
                <div key={answer}>
                  <dt className="text-muted-foreground text-xs">{t(`rsvp_${answer}`)}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{format.number(data.rsvp[answer])}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
