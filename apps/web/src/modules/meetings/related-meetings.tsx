import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Plus, Users } from "lucide-react";
import type { MeetingSummary } from "@crm/shared/api/meetings";
import type { FilterState } from "@crm/shared/filters";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/states";
import type { RelatedSectionProps } from "@/components/records/related-sections";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { relatedMeetingsQuery, type RelatedAnchor } from "./api";
import { MeetingStatusBadge, useMeetingTime } from "./meeting-format";
import { meetingMessages } from "./messages";

const SHOWN = 5;

/** The related-list anchor and the list filter key of a record type. */
function anchorFor(entityType: RelatedSectionProps["entityType"], id: string) {
  switch (entityType) {
    case "contact":
      return { anchor: { contactId: id } as RelatedAnchor, field: "participants", param: "contactId" };
    case "organization":
      return {
        anchor: { organizationId: id } as RelatedAnchor,
        field: "organizations",
        param: "organizationId",
      };
    case "deal":
      return { anchor: { dealId: id } as RelatedAnchor, field: "dealId", param: "dealId" };
    default:
      return null;
  }
}

function MeetingList({ items, label }: { items: MeetingSummary[]; label: string }) {
  const t = useT(meetingMessages);
  const formatTime = useMeetingTime();
  const now = Date.now();
  return (
    <ul className="flex flex-col divide-y" aria-label={label}>
      {items.map((meeting) => {
        const start = meeting.startAt ? new Date(meeting.startAt).getTime() : NaN;
        const end = meeting.endAt ? new Date(meeting.endAt).getTime() : start;
        const ongoing = start <= now && now <= end;
        return (
          <li key={meeting.id} className="flex min-w-0 items-start gap-3 py-2">
            <CalendarClock className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Link to={`/meetings/${meeting.id}`} className="truncate text-sm font-medium hover:underline">
                  {meeting.title}
                </Link>
                {meeting.status !== "planned" ? <MeetingStatusBadge status={meeting.status} /> : null}
                {ongoing && meeting.status === "planned" ? (
                  <span className="text-primary text-xs font-medium">{t("inProgress")}</span>
                ) : null}
              </div>
              <span className="text-muted-foreground text-xs">
                {[formatTime(meeting.startAt, meeting.endAt), meeting.location].filter(Boolean).join(" · ")}
              </span>
            </div>
            <span
              className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-xs"
              title={
                meeting.participantCount === 1
                  ? t("participantCountOne")
                  : t("participantCount", { count: meeting.participantCount })
              }
            >
              <Users className="size-3.5" aria-hidden />
              <span className="sr-only">
                {meeting.participantCount === 1
                  ? t("participantCountOne")
                  : t("participantCount", { count: meeting.participantCount })}
              </span>
              <span aria-hidden>{meeting.participantCount}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** "Meetings" on contact, organization and deal pages: upcoming and recent meetings. */
export function RelatedMeetingsSection({ entityType, entityId }: RelatedSectionProps) {
  const t = useT(meetingMessages);
  const isMember = useHasRole("member");
  const target = anchorFor(entityType, entityId);
  const query = useQuery({
    ...relatedMeetingsQuery(target?.anchor ?? { contactId: entityId }, SHOWN),
    enabled: !!target,
  });
  if (!target) return null;

  const filter: FilterState = {
    connector: "and",
    groups: [{ connector: "and", rules: [{ field: target.field, operator: "equals", value: entityId }] }],
  };
  const data = query.data;
  const total = (data?.upcomingTotal ?? 0) + (data?.pastTotal ?? 0);
  const shown = (data?.upcoming.length ?? 0) + (data?.past.length ?? 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("relatedTitle")}</CardTitle>
        {isMember ? (
          <CardAction>
            <Button asChild variant="outline" size="sm">
              <Link to="/meetings/new" search={{ [target.param]: entityId }}>
                <Plus />
                {t("relatedNew")}
              </Link>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : !data ? (
          <LoadingState />
        ) : total === 0 ? (
          <p className="text-muted-foreground text-sm">{t("relatedNone")}</p>
        ) : (
          <>
            <section className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">{t("relatedUpcoming")}</h3>
              {data.upcoming.length ? (
                <MeetingList items={data.upcoming} label={t("relatedUpcoming")} />
              ) : (
                <p className="text-muted-foreground text-sm">{t("relatedNoUpcoming")}</p>
              )}
            </section>
            {data.past.length ? (
              <section className="flex flex-col gap-1">
                <h3 className="text-sm font-semibold">{t("relatedPast")}</h3>
                <MeetingList items={data.past} label={t("relatedPast")} />
              </section>
            ) : null}
            {total > shown ? (
              <Link
                to="/meetings"
                search={{ filter, sort: "startAt", direction: "desc" }}
                className="text-primary w-fit text-sm font-medium hover:underline"
              >
                {t("relatedMore", { count: total })}
              </Link>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
