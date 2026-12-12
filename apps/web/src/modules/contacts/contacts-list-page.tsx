import { QualityLink } from "../organizations/quality";
import { useCallback } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { Copy, Plus } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { RecordListPage } from "@/components/records/record-list-page";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { parseListSearch, type ListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { AddToSegmentButton } from "@/modules/segments/add-to-segment";
import { contactMessages } from "./messages";

function ContactsListPage() {
  const t = useT(contactMessages);
  const search = contactsRoute.useSearch();
  const navigate = contactsRoute.useNavigate();
  const isMember = useHasRole("member");
  const onSearchChange = useCallback(
    (next: ListSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, replace: options?.replace }),
    [navigate],
  );
  const newButton = isMember ? (
    <Button asChild size="sm">
      <Link to="/contacts/new">
        <Plus />
        {t("newContact")}
      </Link>
    </Button>
  ) : null;
  return (
    <RecordListPage
      entityType="contact"
      title={t("title")}
      search={search}
      onSearchChange={onSearchChange}
      actions={
        <>
          <QualityLink />
          <Button asChild variant="outline" size="sm">
            <Link to="/contacts/duplicates">
              <Copy />
              {t("duplicates")}
            </Link>
          </Button>
          {newButton}
        </>
      }
      emptyAction={newButton}
      bulkActions={(selected) => <AddToSegmentButton contactIds={selected} />}
    />
  );
}

export const contactsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts",
  validateSearch: parseListSearch,
  component: ContactsListPage,
});
