import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { MyFollowUps } from "@crm/shared/api/follow-ups";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { ErrorState } from "@meldgrove/ui/states";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { recordPath } from "@/lib/records";
import { messages } from "./messages";

export function MyFollowUpsCard() {
  const t = useT(messages);
  const format = useFormatter();
  const [all, setAll] = useState(false);
  const query = useQuery({
    queryKey: ["follow-ups", "mine"],
    queryFn: ({ signal }) => api.get<MyFollowUps>("/follow-ups", undefined, signal),
    refetchInterval: 60000,
  });
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data?.items.length) return null;
  const { today, items } = query.data;
  const due = items.filter((item) => item.dueDate <= today);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("mine")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {(all || !due.length ? items : due).map((item) => (
            <li key={item.revision}>
              <Link
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm hover:underline"
                to={recordPath(item.entityType, item.entityId)}
              >
                <span className="min-w-0 flex-1 basis-48 break-words">
                  <span className="block font-medium">{item.action}</span>
                  {item.label}
                </span>
                <time
                  dateTime={item.dueDate}
                  className={item.dueDate < today ? "text-destructive" : "text-muted-foreground"}
                >
                  {t(item.dueDate < today ? "overdue" : item.dueDate === today ? "today" : "upcoming")} ·{" "}
                  {format.date(item.dueDate)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
        {!!due.length && items.length > due.length && (
          <Button variant="link" onClick={() => setAll(!all)}>
            {t(all ? "less" : "more")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
