import { useId, useMemo, useState } from "react";
import { History } from "lucide-react";
import { ACTIVITY_TYPES, type Activity, type ActivityType } from "@crm/shared/api/activities";
import type { RecordType } from "@crm/shared/entities";
import { Button } from "@meldgrove/ui/button";
import { Label } from "@meldgrove/ui/label";
import { Switch } from "@meldgrove/ui/switch";
import { Spinner } from "@meldgrove/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@meldgrove/ui/toggle-group";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { loadFailed } from "@/lib/records";
import { messages } from "../messages";
import { useTimeline } from "../api";
import { zonedDay } from "../lib/zoned-time";
import { MeetingComposer } from "../../appointments/composer";
import { ActivityComposer } from "./activity-composer";
import { ActivityEntry } from "./activity-entry";

export type RecordTimelineProps = {
  entityType: RecordType;
  entityId: string;
  /** The person may add notes and calls (write access to the record). */
  canWrite: boolean;
};

function previousDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date - 1)).toISOString().slice(0, 10);
}

/**
 * The activity timeline of a record: notes, calls, emails,
 * stage changes, … newest first and grouped by day in the person's time
 * zone, with a composer for notes and calls, type filters and paging.
 * Organizations can include the entries of their linked contacts.
 */
export function RecordTimeline(props: RecordTimelineProps) {
  const { entityType, entityId, canWrite } = props;
  const t = useT(messages);
  const formatter = useFormatter();
  const timeZone = useMe().preferences.timeZone;
  const headingId = useId();
  const switchId = useId();
  const [types, setTypes] = useState<ActivityType[]>([]);
  const [includeContacts, setIncludeContacts] = useState(true);
  const query = useTimeline(entityType, entityId, { types, includeContacts });

  const groups = useMemo(() => {
    const items = query.data?.pages.flatMap((page) => page.items) ?? [];
    const byDay: { day: string; items: Activity[] }[] = [];
    for (const item of items) {
      const day = zonedDay(new Date(item.occurredAt), timeZone);
      const last = byDay.at(-1);
      if (last?.day === day) last.items.push(item);
      else byDay.push({ day, items: [item] });
    }
    return byDay;
  }, [query.data, timeZone]);

  const today = zonedDay(new Date(), timeZone);
  const dayLabel = (group: { day: string; items: Activity[] }) =>
    group.day === today
      ? t("today")
      : group.day === previousDay(today)
        ? t("yesterday")
        : formatter.date(group.items[0]!.occurredAt);
  const owner = { entityType, entityId };

  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <h2 id={headingId} className="sr-only">
        {t("timeline")}
      </h2>
      {/* The page stays mounted when only the record changes: a note belongs to one record. */}
      {canWrite ? (
        <ActivityComposer key={`${entityType}:${entityId}`} entityType={entityType} entityId={entityId} />
      ) : null}
      {canWrite && entityType === "contact" ? <MeetingComposer key={entityId} contactId={entityId} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="multiple"
          value={types}
          onValueChange={(value) => setTypes(value as ActivityType[])}
          variant="outline"
          size="sm"
          spacing={1}
          className="flex-wrap"
          aria-label={t("filter")}
        >
          {ACTIVITY_TYPES.filter((type) => type !== "attendance" || entityType === "contact").map((type) => (
            <ToggleGroupItem key={type} value={type}>
              {t(`type_${type}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {types.length > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => setTypes([])}>
            {t("allTypes")}
          </Button>
        ) : null}
        {entityType === "organization" ? (
          <div className="flex items-center gap-2">
            <Switch id={switchId} checked={includeContacts} onCheckedChange={setIncludeContacts} />
            <Label htmlFor={switchId}>{t("includeContacts")}</Label>
          </div>
        ) : null}
      </div>

      {query.isPending ? (
        <LoadingState />
      ) : loadFailed(query) ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<History />}
          title={types.length > 0 ? t("emptyFiltered") : t("empty")}
          description={types.length > 0 ? undefined : t("emptyText")}
        />
      ) : (
        <div className="space-y-6" aria-busy={query.isFetching || undefined}>
          {groups.map((group) => (
            <section key={group.day} aria-labelledby={`${headingId}-${group.day}`}>
              <h3
                id={`${headingId}-${group.day}`}
                className="text-muted-foreground mb-2 text-xs font-medium tracking-wide uppercase"
              >
                {dayLabel(group)}
              </h3>
              <ol className="space-y-3">
                {group.items.map((activity) => (
                  <ActivityEntry key={activity.id} activity={activity} owner={owner} />
                ))}
              </ol>
            </section>
          ))}
          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                onClick={() => void query.fetchNextPage()}
                disabled={query.isFetchingNextPage}
              >
                {query.isFetchingNextPage ? <Spinner /> : null}
                {t("loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
