import { QualityLink } from "./quality";
import { useCallback } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { RecordListPage } from "@/components/records/record-list-page";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { parseListSearch, type ListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { organizationMessages } from "./messages";

function OrganizationsListPage() {
  const t = useT(organizationMessages);
  const search = organizationsRoute.useSearch();
  const navigate = organizationsRoute.useNavigate();
  const isMember = useHasRole("member");
  const onSearchChange = useCallback(
    (next: ListSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, replace: options?.replace }),
    [navigate],
  );
  const newButton = isMember ? (
    <Button asChild size="sm">
      <Link to="/organizations/new">
        <Plus />
        {t("newOrganization")}
      </Link>
    </Button>
  ) : null;
  return (
    <RecordListPage
      entityType="organization"
      title={t("title")}
      search={search}
      onSearchChange={onSearchChange}
      actions={
        <>
          <QualityLink /> {newButton}
        </>
      }
      emptyAction={newButton}
    />
  );
}

export const organizationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations",
  validateSearch: parseListSearch,
  component: OrganizationsListPage,
});
