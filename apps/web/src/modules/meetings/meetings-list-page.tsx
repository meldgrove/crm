import { useCallback } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { RecordListPage } from "@/components/records/record-list-page";
import { useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { nextSearch, parseListSearch, type ListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { meetingMessages } from "./messages";
import {
  activeQuickFilter,
  dayIn,
  QUICK_FILTERS,
  quickFilterSearch,
  type QuickFilter,
} from "./quick-filters";

function MeetingsListPage() {
  const t = useT(meetingMessages);
  const me = useMe();
  const search = meetingsRoute.useSearch();
  const navigate = meetingsRoute.useNavigate();
  const isMember = useHasRole("member");
  const onSearchChange = useCallback(
    (next: ListSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, replace: options?.replace }),
    [navigate],
  );
  const active = activeQuickFilter(search, me.user.id);
  const choose = (value: string) => {
    if (!value) return;
    const patch = quickFilterSearch(value as QuickFilter, {
      userId: me.user.id,
      today: dayIn(me.organization.defaultTimeZone),
    });
    onSearchChange(nextSearch(search, patch));
  };
  const newButton = isMember ? (
    <Button asChild size="sm">
      <Link to="/meetings/new">
        <Plus />
        {t("newMeeting")}
      </Link>
    </Button>
  ) : null;
  return (
    <RecordListPage
      entityType="meeting"
      title={t("title")}
      search={search}
      onSearchChange={onSearchChange}
      actions={
        <>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={active ?? ""}
            onValueChange={choose}
            aria-label={t("quickFilters")}
            className="flex-wrap"
          >
            {QUICK_FILTERS.map((filter) => (
              <ToggleGroupItem key={filter} value={filter} className="px-3">
                {filter === "all" ? t("allFilter") : t(filter)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {newButton}
        </>
      }
      emptyAction={newButton}
    />
  );
}

export const meetingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/meetings",
  validateSearch: parseListSearch,
  component: MeetingsListPage,
});
