import { useId, useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import type { SimilarOrganization, SimilarOrganizationsQuery } from "@crm/shared/api/organizations";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Badge } from "@meldgrove/ui/badge";
import { useDebounced } from "@/components/records/hooks";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { organizationKeys } from "./api";
import { organizationMessages } from "./messages";

/** Whether the input is enough to look for duplicates. */
function searchable(query: SimilarOrganizationsQuery): boolean {
  return (query.name?.trim().length ?? 0) >= 3 || !!query.website?.trim() || !!query.email?.includes("@");
}

/**
 * Organizations that may be the one being created: similar names, or the
 * same website or email domain. Shown while typing; links open in a new tab
 * so the form keeps its input.
 */
export function SimilarOrganizations(props: {
  name: string;
  website: string;
  email: string;
  excludeId?: string;
  onSelect?: (value: { id: string; label: string }) => void;
}) {
  const t = useT(organizationMessages);
  const headingId = useId();
  // Debounce a string: a new object on every render would restart the timer forever.
  const key = useDebounced(
    JSON.stringify([props.name.trim(), props.website.trim(), props.email.trim()]),
    400,
  );
  const query = useMemo<SimilarOrganizationsQuery>(() => {
    const [name, website, email] = JSON.parse(key) as [string, string, string];
    return {
      name: name || undefined,
      website: website || undefined,
      email: email || undefined,
      excludeId: props.excludeId,
    };
  }, [key, props.excludeId]);
  const similar = useQuery({
    queryKey: organizationKeys.similar(query),
    queryFn: async ({ signal }) =>
      (
        await api.get<{ items: SimilarOrganization[] }>(
          "/organizations/similar",
          { name: query.name, website: query.website, email: query.email, excludeId: query.excludeId },
          signal,
        )
      ).items,
    enabled: searchable(query),
    placeholderData: props.excludeId ? undefined : keepPreviousData,
    staleTime: 15_000,
  });
  const items = searchable(query) ? (similar.data ?? []) : [];
  if (items.length === 0) return null;
  return (
    <Alert role="status" aria-labelledby={headingId}>
      <Copy />
      <AlertTitle id={headingId}>{t("similarTitle")}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        {!props.excludeId ? <p>{t("similarText")}</p> : null}
        <ul className="flex flex-col gap-1.5">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Link
                to="/organizations/$id"
                params={{ id: item.id }}
                target="_blank"
                rel="noopener"
                className="text-foreground font-medium underline-offset-4 hover:underline"
              >
                {item.name}
              </Link>
              {[item.type, item.addressCity].filter(Boolean).length ? (
                <span className="text-muted-foreground text-xs">
                  {[item.type, item.addressCity].filter(Boolean).join(" · ")}
                </span>
              ) : null}
              {item.reasons.map((reason) => (
                <Badge key={reason} variant="outline">
                  {t(`reason_${reason}`)}
                </Badge>
              ))}
              {props.onSelect ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => props.onSelect?.({ id: item.id, label: item.name })}
                >
                  {t("reviewPair")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
