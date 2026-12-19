import { createRoute, Link, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import type { ContactEvents, Details, Listing } from "@crm/shared/api/events";
import { registerRelatedSection, type RelatedSectionProps } from "@/components/records/related-sections";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { api, ApiError } from "@/lib/api";
import { useModuleEnabled } from "@/lib/modules";
import { appRoute } from "@/routes/app";
import { guestState, useEventsT } from "./messages";
import { EventDetails } from "./details";
import { EventEditor } from "./editor";

const eventsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events",
  validateSearch: z.object({
    event: z.uuid().optional(),
    create: z.boolean().optional(),
    edit: z.boolean().optional(),
  }),
  component: EventsPage,
});
export const routes: AnyRoute[] = [eventsRoute];

function EventsPage() {
  const { event, create, edit } = eventsRoute.useSearch();
  const t = useEventsT();
  return (
    <Page>
      {(create || event) && (
        <div>
          <Button variant="ghost" size="sm" className="-ml-2" asChild>
            <Link to="/events">
              <ChevronLeft />
              {t("all")}
            </Link>
          </Button>
        </div>
      )}
      {event ? <EventView key={event} id={event} edit={!!edit} /> : create ? <EventEditor /> : <EventList />}
    </Page>
  );
}

function EventList() {
  const t = useEventsT();
  const list = useQuery({
    queryKey: ["events", "list"],
    queryFn: ({ signal }) => api.get<Listing>("/events", undefined, signal),
    staleTime: 0,
  });
  return (
    <>
      <PageHeader
        title={t("events")}
        actions={
          <Button asChild>
            <Link to="/events" search={{ create: true }}>
              <Plus />
              {t("newEvent")}
            </Link>
          </Button>
        }
      />
      {list.isPending ? (
        <LoadingState />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.events.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyHint")} icon={<CalendarDays />} />
      ) : (
        <ul className="divide-y rounded-xl border">
          {list.data.events.map((e) => (
            <li key={e.id}>
              <Link
                to="/events"
                search={{ event: e.id }}
                className="hover:bg-muted/50 flex items-center gap-3 p-4"
              >
                <CalendarDays aria-hidden className="text-muted-foreground size-5 shrink-0" />
                <span className="grid min-w-0 flex-1 gap-1">
                  <strong className="wrap-anywhere font-medium">{e.title}</strong>
                  <span className="text-muted-foreground text-sm">
                    {t(e.visibility)} · {t(e.status)}
                  </span>
                </span>
                <ChevronRight className="text-muted-foreground size-4 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function EventView({ id, edit }: { id: string; edit: boolean }) {
  const details = useQuery({
    queryKey: ["events", "detail", id],
    queryFn: ({ signal }) => api.get<Details>("/events/" + id, undefined, signal),
    staleTime: 0,
    refetchInterval: edit ? false : 60000,
    gcTime: 0,
  });
  const canInviteSegments = useHasRole("manager");
  if (details.isPending) return <LoadingState />;
  const inaccessible = details.error instanceof ApiError && [401, 403, 404].includes(details.error.status);
  if (!details.data || inaccessible)
    return <ErrorState error={details.error} onRetry={() => void details.refetch()} />;
  return (
    <>
      {details.isError && <ErrorState error={details.error} onRetry={() => void details.refetch()} />}
      {edit && ["published", "draft"].includes(details.data.event.status) ? (
        <EventEditor details={details.data} />
      ) : (
        <EventDetails
          data={details.data}
          canInviteSegments={canInviteSegments}
          refresh={async () => {
            await details.refetch();
          }}
        />
      )}
    </>
  );
}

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

registerRelatedSection({
  id: "events.contact",
  entityTypes: ["contact"],
  order: 55,
  component: ContactRegistrations,
});
