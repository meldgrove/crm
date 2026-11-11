import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Building2,
  CalendarClock,
  CalendarDays,
  FileUp,
  HandCoins,
  Plus,
  UserPlus,
  Users,
  Workflow,
} from "lucide-react";
import { ACTIVITY_TYPES, type ActivityType } from "@crm/shared/api/activities";
import type { Dashboard } from "@crm/shared/api/dashboard";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useActorLabel } from "@/components/records/field-value";
import { useFormatter, useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { recordPath } from "@/lib/records";
import { dashboardQuery } from "./api";
import { homeMessages } from "./messages";
import { PipelineChart } from "./pipeline-chart";

type Translate = ReturnType<typeof useHomeT>;
const useHomeT = () => useT(homeMessages);

/** The hour of day in the person's time zone, for the greeting. */
function hourIn(timeZone: string, now = new Date()): number {
  try {
    const hour = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone }).format(
      now,
    );
    return Number(hour);
  } catch {
    return now.getHours();
  }
}

function greetingKey(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

function SectionCard(props: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  id: string;
}) {
  return (
    <section aria-labelledby={props.id}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id={props.id} className="text-base font-semibold">
              {props.title}
            </h2>
          </CardTitle>
          {props.description ? <CardDescription>{props.description}</CardDescription> : null}
          {props.action ? <CardAction>{props.action}</CardAction> : null}
        </CardHeader>
        <CardContent>{props.children}</CardContent>
      </Card>
    </section>
  );
}

function QuickActions() {
  const t = useHomeT();
  const actions = [
    { to: "/contacts/new", label: t("newContact"), icon: UserPlus },
    { to: "/deals/new", label: t("newDeal"), icon: HandCoins },
    { to: "/meetings/new", label: t("newMeeting"), icon: CalendarClock },
    { to: "/events/new", label: t("newEvent"), icon: CalendarDays },
  ];
  return (
    <nav aria-label={t("quickActions")} className="flex flex-wrap gap-2">
      {actions.map((action) => (
        <Button key={action.to} asChild size="sm" variant="outline">
          <Link to={action.to}>
            <action.icon />
            {action.label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}

function Stats({ counts }: { counts: Dashboard["counts"] }) {
  const t = useHomeT();
  const format = useFormatter();
  const stats = [
    { to: "/contacts", label: t("contacts"), value: counts.contacts, icon: Users },
    { to: "/organizations", label: t("organizations"), value: counts.organizations, icon: Building2 },
    { to: "/deals", label: t("openDeals"), value: counts.openDeals, icon: HandCoins },
  ];
  return (
    <section aria-label={t("statsLabel")}>
      <ul className="grid gap-4 sm:grid-cols-3">
        {stats.map((stat) => (
          <li key={stat.to}>
            <Link
              to={stat.to}
              className="bg-card hover:bg-muted/50 focus-visible:ring-ring flex items-center justify-between gap-3 rounded-xl border p-4 shadow-xs outline-none focus-visible:ring-2"
            >
              <span className="flex flex-col gap-1">
                <span className="text-muted-foreground text-sm">{stat.label}</span>
                <span className="text-2xl font-semibold tabular-nums">{format.number(stat.value)}</span>
              </span>
              <stat.icon className="text-muted-foreground size-5" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Shown while the organization has no contacts or no pipeline yet. */
function GettingStarted({ data }: { data: Dashboard }) {
  const t = useHomeT();
  const isAdmin = useHasRole("admin");
  const canWrite = useHasRole("member");
  const steps: { to: string; title: string; text: string; icon: typeof FileUp }[] = [];
  if (data.counts.contacts === 0) {
    if (isAdmin)
      steps.push({
        to: "/admin/import-export",
        title: t("startImport"),
        text: t("startImportText"),
        icon: FileUp,
      });
    if (canWrite)
      steps.push({
        to: "/contacts/new",
        title: t("startContact"),
        text: t("startContactText"),
        icon: UserPlus,
      });
  }
  if (!data.pipeline && isAdmin) {
    steps.push({
      to: "/admin/pipelines",
      title: t("startPipeline"),
      text: t("startPipelineText"),
      icon: Workflow,
    });
  }
  if (steps.length === 0) {
    if (data.counts.contacts > 0 || canWrite) return null;
    return <EmptyState title={t("gettingStarted")} description={t("startViewer")} />;
  }
  return (
    <SectionCard id="home-start" title={t("gettingStarted")} description={t("gettingStartedText")}>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map((step) => (
          <li key={step.to}>
            <Link
              to={step.to}
              className="hover:bg-muted/50 focus-visible:ring-ring flex h-full items-start gap-3 rounded-lg border p-3 outline-none focus-visible:ring-2"
            >
              <step.icon className="text-primary mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">{step.title}</span>
                <span className="text-muted-foreground text-sm">{step.text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function MyDeals({ deals }: { deals: Dashboard["myDeals"] }) {
  const t = useHomeT();
  const format = useFormatter();
  return (
    <SectionCard
      id="home-deals"
      title={t("myDeals")}
      description={deals.count > 0 ? t("myDealsCount", { count: format.number(deals.count) }) : undefined}
      action={
        <Button asChild variant="ghost" size="sm">
          <Link to="/deals">
            {t("viewAll")}
            <ArrowRight />
          </Link>
        </Button>
      }
    >
      {deals.count === 0 ? (
        <div className="text-sm">
          <p className="font-medium">{t("noDeals")}</p>
          <p className="text-muted-foreground">{t("noDealsText")}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-muted-foreground">{t("total")}</dt>
              {deals.totals.map((money) => (
                <dd key={money.currency} className="font-semibold tabular-nums">
                  {format.currency(money.total, money.currency)}
                </dd>
              ))}
            </div>
            <div>
              <dt className="text-muted-foreground">{t("weighted")}</dt>
              {deals.totals.map((money) => (
                <dd key={money.currency} className="font-semibold tabular-nums">
                  {format.currency(money.weighted, money.currency)}
                </dd>
              ))}
            </div>
          </dl>
          <ul className="divide-y">
            {deals.next.map((deal) => (
              <li
                key={deal.id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2"
              >
                <span className="flex min-w-0 flex-col">
                  <Link
                    to={`/deals/${deal.id}`}
                    className="truncate font-medium underline-offset-4 hover:underline"
                  >
                    {deal.title}
                  </Link>
                  <span className="text-muted-foreground text-xs">
                    {deal.stage.name}
                    {deal.organization ? ` · ${deal.organization.label}` : ""} ·{" "}
                    {deal.expectedCloseDate
                      ? t("closes", { date: format.date(deal.expectedCloseDate) })
                      : t("noCloseDate")}
                  </span>
                </span>
                <span className="text-sm tabular-nums">
                  {deal.amount === null ? "—" : format.currency(deal.amount, deal.currency)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}

function PipelineCard({ pipeline }: { pipeline: Dashboard["pipeline"] }) {
  const t = useHomeT();
  const isAdmin = useHasRole("admin");
  if (!pipeline) {
    return (
      <SectionCard id="home-pipeline" title={t("noPipeline")}>
        <div className="flex flex-col items-start gap-3 text-sm">
          <p className="text-muted-foreground">
            {t("noPipelineText")} {isAdmin ? null : t("noPipelineViewer")}
          </p>
          {isAdmin ? (
            <Button asChild size="sm" variant="outline">
              <Link to="/admin/pipelines">
                <Plus />
                {t("startPipeline")}
              </Link>
            </Button>
          ) : null}
        </div>
      </SectionCard>
    );
  }
  return (
    <SectionCard
      id="home-pipeline"
      title={t("pipeline", { name: pipeline.name })}
      description={t("pipelineChart")}
    >
      <PipelineChart stages={pipeline.stages} />
    </SectionCard>
  );
}

function Meetings({ meetings }: { meetings: Dashboard["upcomingMeetings"] }) {
  const t = useHomeT();
  const format = useFormatter();
  return (
    <SectionCard id="home-meetings" title={t("meetings")}>
      {meetings.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("noMeetings")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {meetings.map((meeting) => (
            <li key={meeting.id} className="flex flex-col gap-0.5">
              <Link to={`/meetings/${meeting.id}`} className="font-medium underline-offset-4 hover:underline">
                {meeting.title}
              </Link>
              <span className="text-muted-foreground text-xs">
                {format.dateTime(meeting.startAt)}
                {meeting.location ? ` · ${meeting.location}` : ""}
              </span>
              {meeting.isOwner ? null : (
                <Badge variant="outline" className="w-fit">
                  {t("participant")}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function Events({ events }: { events: Dashboard["upcomingEvents"] }) {
  const t = useHomeT();
  const format = useFormatter();
  return (
    <SectionCard id="home-events" title={t("events")}>
      {events.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("noEvents")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {events.map((event) => (
            <li key={event.id} className="flex flex-col gap-0.5">
              <Link to={`/events/${event.id}`} className="font-medium underline-offset-4 hover:underline">
                {event.title}
              </Link>
              <span className="text-muted-foreground text-xs">{format.dateTime(event.startAt)}</span>
              <span className="text-xs">
                {event.capacity === null
                  ? t("registered", { count: format.number(event.registered) })
                  : t("registeredOf", {
                      count: format.number(event.registered),
                      capacity: format.number(event.capacity),
                    })}
                {event.waitlisted > 0
                  ? ` · ${t("waitlisted", { count: format.number(event.waitlisted) })}`
                  : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function activityText(entry: Dashboard["recentActivity"][number], t: Translate): string {
  const title = entry.title?.trim();
  if (title) return title;
  const type = (ACTIVITY_TYPES as readonly string[]).includes(entry.type)
    ? (entry.type as ActivityType)
    : "system";
  return t(`activity_${type}`);
}

function RecentActivity({ activity }: { activity: Dashboard["recentActivity"] }) {
  const t = useHomeT();
  const format = useFormatter();
  const actorLabel = useActorLabel();
  return (
    <SectionCard id="home-activity" title={t("activity")}>
      {activity.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("noActivity")}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {activity.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-0.5 text-sm">
              <span>
                <span className="font-medium">{activityText(entry, t)}</span>
                <span className="text-muted-foreground"> · </span>
                <Link
                  to={recordPath(entry.record.type, entry.record.id)}
                  className="underline-offset-4 hover:underline"
                >
                  {entry.record.label || t("untitled")}
                </Link>
              </span>
              <span className="text-muted-foreground text-xs">
                {t(`type_${entry.record.type}`)} · {actorLabel(entry.actor)} ·{" "}
                <time dateTime={entry.occurredAt} title={format.dateTime(entry.occurredAt)}>
                  {format.relative(entry.occurredAt)}
                </time>
              </span>
            </li>
          ))}
        </ol>
      )}
    </SectionCard>
  );
}

function MyRecords({ records }: { records: Dashboard["myRecords"] }) {
  const t = useHomeT();
  const format = useFormatter();
  return (
    <SectionCard id="home-records" title={t("myRecords")} description={t("myRecordsText")}>
      {records.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("noRecords")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {records.map((record) => (
            <li
              key={`${record.type}-${record.id}`}
              className="flex items-baseline justify-between gap-3 text-sm"
            >
              <span className="flex min-w-0 items-baseline gap-2">
                <Badge variant="outline" className="shrink-0">
                  {t(`type_${record.type}`)}
                </Badge>
                <Link
                  to={recordPath(record.type, record.id)}
                  className="truncate underline-offset-4 hover:underline"
                >
                  {record.label || t("untitled")}
                </Link>
              </span>
              <time dateTime={record.updatedAt} className="text-muted-foreground shrink-0 text-xs">
                {format.relative(record.updatedAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** The start page: greeting, quick actions, totals, deals, pipeline, schedule and activity. */
export function HomePage() {
  const me = useMe();
  const t = useHomeT();
  const canWrite = useHasRole("member");
  const dashboard = useQuery(dashboardQuery);
  const greeting = t(greetingKey(hourIn(me.preferences.timeZone)), { name: me.user.name });
  return (
    <Page>
      <PageHeader
        title={greeting}
        description={t("description")}
        actions={canWrite ? <QuickActions /> : null}
      />
      {dashboard.isPending ? (
        <LoadingState />
      ) : dashboard.isError ? (
        <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />
      ) : (
        <>
          <GettingStarted data={dashboard.data} />
          <Stats counts={dashboard.data.counts} />
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
              <MyDeals deals={dashboard.data.myDeals} />
              <PipelineCard pipeline={dashboard.data.pipeline} />
              <RecentActivity activity={dashboard.data.recentActivity} />
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              <Meetings meetings={dashboard.data.upcomingMeetings} />
              <Events events={dashboard.data.upcomingEvents} />
              <MyRecords records={dashboard.data.myRecords} />
            </div>
          </div>
        </>
      )}
    </Page>
  );
}
