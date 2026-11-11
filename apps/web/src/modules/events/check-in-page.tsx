import { useState } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, Search, Undo2 } from "lucide-react";
import { expectedAtDoor, mayCheckIn, type Event, type Registration } from "@crm/shared/api/events";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { useDebounced } from "@/components/records/hooks";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useLocale, useT } from "@/i18n";
import { appRoute } from "@/routes/app";
import { eventQuery, registrationsQuery } from "./api";
import { RegistrationStatusBadge } from "./badges";
import { formatEventWhen } from "./format";
import { eventMessages } from "./messages";
import { useRegistrationActions } from "./registration-actions";

const PAGE = 50;

function Person({
  registration,
  canWrite,
  busy,
  onCheckIn,
  onUndo,
}: {
  registration: Registration;
  canWrite: boolean;
  busy: boolean;
  onCheckIn: () => void;
  onUndo: () => void;
}) {
  const t = useT(eventMessages);
  const format = useFormatter();
  const name = registration.contact.label;
  const expected = expectedAtDoor(registration.status);
  return (
    <li>
      <Card className="py-3">
        <CardContent className="flex items-center gap-3 px-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-medium">{name}</p>
            {registration.contact.email ? (
              <p className="text-muted-foreground truncate text-sm">{registration.contact.email}</p>
            ) : null}
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <RegistrationStatusBadge registration={registration} />
              {registration.status === "attended" && registration.checkedInAt ? (
                <span className="text-muted-foreground text-xs">{format.time(registration.checkedInAt)}</span>
              ) : null}
              {!expected && mayCheckIn(registration.status) ? (
                <span className="text-muted-foreground text-xs">{t("notExpected")}</span>
              ) : null}
            </div>
          </div>
          {canWrite ? (
            registration.status === "attended" ? (
              <Button
                type="button"
                variant="outline"
                className="h-11 shrink-0"
                disabled={busy}
                aria-label={`${t("undoCheckIn")}: ${name}`}
                onClick={onUndo}
              >
                <Undo2 />
                <span className="hidden sm:inline">{t("undoCheckIn")}</span>
              </Button>
            ) : expected ? (
              <Button
                type="button"
                className="h-11 shrink-0 px-5"
                disabled={busy}
                aria-label={`${t("checkIn")}: ${name}`}
                onClick={onCheckIn}
              >
                <Check />
                {t("checkIn")}
              </Button>
            ) : mayCheckIn(registration.status) ? (
              <Button
                type="button"
                variant="outline"
                className="h-11 shrink-0"
                disabled={busy}
                aria-label={`${t("checkInAnyway")}: ${name}`}
                onClick={onCheckIn}
              >
                {t("checkInAnyway")}
              </Button>
            ) : null
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}

/** The door: search, counts and one tap per person. Works on a phone. */
export function CheckIn({ event }: { event: Event }) {
  const t = useT(eventMessages);
  const locale = useLocale();
  const isMember = useHasRole("member");
  const actions = useRegistrationActions();
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const search = useDebounced(q.trim());
  const list = useQuery(
    registrationsQuery(event.id, {
      pageSize: limit,
      sort: "name",
      direction: "asc",
      ...(search ? { q: search } : {}),
    }),
  );
  const canWrite = isMember && levelAtLeast(event.access, "write");
  const counts = list.data?.counts;
  const expected = counts ? counts.registered + counts.attended : 0;
  const checked = counts?.attended ?? 0;
  const busyId =
    (actions.checkIn.isPending && actions.checkIn.variables?.id) ||
    (actions.undoCheckIn.isPending && actions.undoCheckIn.variables?.id) ||
    null;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <Link
        to="/events/$id"
        params={{ id: event.id }}
        className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-sm"
      >
        <ChevronLeft className="size-4" />
        {t("backToEvent")}
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight break-words">
          {t("checkInTitle", { name: event.title })}
        </h1>
        <p className="text-muted-foreground text-sm">{formatEventWhen(event, locale)}</p>
      </header>
      {counts ? (
        <div className="flex flex-col gap-2" aria-live="polite">
          <p className="text-lg font-semibold tabular-nums">{t("expectedCount", { checked, expected })}</p>
          <Progress
            value={expected ? (checked / expected) * 100 : 0}
            aria-label={t("expectedCount", { checked, expected })}
          />
        </div>
      ) : null}
      <div className="bg-background/95 sticky top-0 z-10 -mx-4 px-4 py-2 backdrop-blur">
        <div className="relative">
          <Search
            className="text-muted-foreground pointer-events-none absolute top-3.5 left-3 size-4"
            aria-hidden
          />
          <Input
            type="search"
            className="h-11 pl-9 text-base"
            value={q}
            placeholder={t("searchPeople")}
            aria-label={t("searchPeople")}
            autoComplete="off"
            onChange={(change) => {
              setQ(change.target.value);
              setLimit(PAGE);
            }}
          />
        </div>
      </div>
      {list.isPending ? (
        <LoadingState />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState title={search ? t("nobodyFound") : t("nobodyYet")} />
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {list.data.items.map((registration) => (
              <Person
                key={registration.id}
                registration={registration}
                canWrite={canWrite}
                busy={busyId === registration.id}
                onCheckIn={() => actions.checkIn.mutate(registration)}
                onUndo={() => actions.undoCheckIn.mutate(registration)}
              />
            ))}
          </ul>
          {list.data.total > list.data.items.length ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setLimit((current) => Math.min(200, current + PAGE))}
              disabled={limit >= 200}
            >
              {list.isFetching ? <Spinner /> : null}
              {t("loadMore")}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function CheckInPage() {
  const { id } = checkInRoute.useParams();
  const event = useQuery(eventQuery(id));
  if (event.isPending) return <LoadingState />;
  if (event.isError) return <ErrorState error={event.error} onRetry={() => void event.refetch()} />;
  return <CheckIn event={event.data} />;
}

export const checkInRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events/$id/check-in",
  component: CheckInPage,
});
