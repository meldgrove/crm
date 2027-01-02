import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { ErrorState } from "@meldgrove/ui/states";
import type { ContactEvents } from "@crm/shared/api/events";
import type { RelatedSectionProps } from "@/components/records/related-sections";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { api } from "@/lib/api";
import { useModuleEnabled } from "@/lib/modules";
import { guestState, useEventsT } from "./messages";

export function ContactRegistrations({ entityId }: RelatedSectionProps) {
  const t = useEventsT();
  const format = useFormatter();
  const enabled = useModuleEnabled("events");
  const member = useHasRole("member");
  const events = useQuery({
    queryKey: ["events", "contact", entityId],
    queryFn: ({ signal }) => api.get<ContactEvents>("/events/by-contact/" + entityId, undefined, signal),
    enabled: enabled && member,
    staleTime: 0,
    refetchInterval: 60000,
    gcTime: 0,
  });
  if (!enabled || !member || events.isPending || (events.isSuccess && !events.data.items.length)) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("events")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {events.isError ? (
          <ErrorState error={events.error} onRetry={() => void events.refetch()} />
        ) : (
          <ul className="divide-y">
            {events.data.items.map((row, index) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 py-2"
                key={row.eventId + index}
              >
                <div className="min-w-0 wrap-anywhere">
                  <Link
                    className="font-medium underline-offset-4 hover:underline"
                    to="/events"
                    search={{ event: row.eventId }}
                  >
                    {row.title}
                  </Link>
                  <div className="text-muted-foreground text-xs">
                    {row.session} · <time dateTime={row.starts}>{format.dateTime(row.starts)}</time>
                  </div>
                </div>
                <span className="text-sm">{guestState(t, row.state)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
