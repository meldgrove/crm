import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { AppointmentDetail, AppointmentList } from "@crm/shared/api/appointments";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@meldgrove/ui/card";
import { Button } from "@meldgrove/ui/button";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter, useMe } from "@/hooks/use-me";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { entityPath } from "../activities/lib/entity-links";
import { messages } from "./messages";

function Appointment({ id }: { id: string }) {
  const t = useT(messages),
    formatter = useFormatter();
  const query = useQuery({
    queryKey: ["appointment-archive", useMe().user.id, id],
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => api.get<AppointmentDetail>(`/appointment-archive/${id}`, undefined, signal),
  });
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const item = query.data;
  return (
    <article className="space-y-3 break-words">
      <h3 className="font-semibold">{item.title}</h3>
      <p>
        {item.startAt ? formatter.dateTime(item.startAt) : null}
        {item.endAt ? ` – ${formatter.dateTime(item.endAt)}` : null}
      </p>
      {(["location", "description", "notes"] as const).map((field) =>
        item[field] ? (
          <div key={field}>
            <h4 className="font-medium">{t(field)}</h4>
            <p className="whitespace-pre-wrap">{item[field]}</p>
          </div>
        ) : null,
      )}
      {item.entries.map((entry, i) => (
        <div className="space-y-1 border-t pt-2" key={i}>
          <p>{formatter.dateTime(entry.occurredAt)}</p>
          <p className="font-medium">{entry.title}</p>
          <p className="whitespace-pre-wrap">{entry.body}</p>
        </div>
      ))}
      {item.links.length ? (
        <div>
          <h4 className="font-medium">{t("links")}</h4>
          <ul>
            {item.links.map(({ type, id }) => (
              <li key={type + id}>
                <Link to={entityPath(type, id)!} className="underline">
                  {t(type)} · {id}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

function ArchiveList() {
  const t = useT(messages),
    c = useT(common),
    formatter = useFormatter();
  const [chosen, setChosen] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["appointment-archive", useMe().user.id],
    gcTime: 0,
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.get<AppointmentList>("/appointment-archive", { after: pageParam }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
  });
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (chosen)
    return (
      <>
        <Button
          variant="outline"
          onClick={() => {
            setChosen(null);
            void query.refetch();
          }}
        >
          {c("back")}
        </Button>
        <Appointment id={chosen} />
      </>
    );
  const items = query.data.pages.flatMap((p) => p.items);
  if (!items.length) return <p>{t("empty")}</p>;
  return (
    <>
      <ul>
        {items.map((row) => (
          <li key={row.id}>
            <Button
              variant="link"
              className="h-auto max-w-full justify-start px-0 text-left whitespace-normal"
              onClick={() => setChosen(row.id)}
            >
              <span className="min-w-0 break-words">
                {row.startAt ? `${formatter.date(row.startAt)} · ` : null}
                {row.title}
              </span>
            </Button>
          </li>
        ))}
      </ul>
      {query.hasNextPage ? (
        <Button
          variant="outline"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("more")}
        </Button>
      ) : null}
    </>
  );
}

export function AppointmentArchiveCard() {
  const [open, setOpen] = useState(false);
  const t = useT(messages),
    c = useT(common);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("archive")}</CardTitle>
        <CardDescription>{t("private")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? c("close") : t("show")}
        </Button>
        {open ? <ArchiveList /> : null}
      </CardContent>
    </Card>
  );
}
