import { useCallback } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordListPage } from "@/components/records/record-list-page";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { parseListSearch, type ListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { eventMessages } from "./messages";

function EventsListPage() {
  const t = useT(eventMessages);
  const search = eventsRoute.useSearch();
  const navigate = eventsRoute.useNavigate();
  const isMember = useHasRole("member");
  const onSearchChange = useCallback(
    (next: ListSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, replace: options?.replace }),
    [navigate],
  );
  const newButton = isMember ? (
    <Button asChild size="sm">
      <Link to="/events/new">
        <Plus />
        {t("newEvent")}
      </Link>
    </Button>
  ) : null;
  return (
    <RecordListPage
      entityType="event"
      title={t("title")}
      search={search}
      onSearchChange={onSearchChange}
      actions={newButton}
      emptyAction={newButton}
    />
  );
}

export const eventsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/events",
  validateSearch: parseListSearch,
  component: EventsListPage,
});
