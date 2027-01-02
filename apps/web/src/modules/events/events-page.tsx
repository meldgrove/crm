import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import type { Details, Listing } from "@crm/shared/api/events";
import { useHasRole } from "@/hooks/use-me";
import { api, ApiError } from "@/lib/api";
import { useEventsT } from "./messages";
import { EventDetails } from "./details";
import { EventEditor } from "./editor";
import { eventsRoute } from "./routes";

export function EventsPage() {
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
