import { Link } from "@tanstack/react-router";
import { UserMinus } from "lucide-react";
import { toast } from "sonner";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { AddToSegmentButton } from "./add-to-segment";
import { useChangeMembers, useContactSegments } from "./api";
import { segmentMessages } from "./messages";
import { SegmentTypeBadge } from "./segments-page";

/** Membership is edited on the segment. Read access to the contact is enough. */
export function ContactSegments({ contactId, version }: { contactId: string; version: number }) {
  const t = useT(segmentMessages);
  const isMember = useHasRole("member");
  const memberships = useContactSegments(contactId, version);
  const change = useChangeMembers();

  const remove = async (segmentId: string, name: string) => {
    try {
      const result = await change.mutateAsync({ segmentId, change: "remove", contactIds: [contactId] });
      if (result.skipped.length) toast.warning(t("contactUnavailable"));
      else toast.success(t("removedFromSegment", { name }));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>
          <h2>{t("title")}</h2>
        </CardTitle>
        {memberships.isSuccess ? (
          <AddToSegmentButton
            contactIds={[contactId]}
            excludeIds={memberships.data.items.map((item) => item.id)}
          />
        ) : null}
      </CardHeader>
      <CardContent>
        {memberships.isPending ? (
          <LoadingState />
        ) : memberships.isError ? (
          <ErrorState error={memberships.error} onRetry={() => void memberships.refetch()} />
        ) : (
          <>
            {memberships.data.items.length ? (
              <ul className="divide-y">
                {memberships.data.items.map((segment) => (
                  <li key={segment.id} className="flex items-center gap-2 py-2">
                    <Link
                      to="/segments/$id"
                      params={{ id: segment.id }}
                      className="min-w-0 flex-1 font-medium break-words underline-offset-4 hover:underline"
                    >
                      {segment.name}
                    </Link>
                    <SegmentTypeBadge type={segment.type} />
                    {isMember && segment.type === "static" && levelAtLeast(segment.access, "write") ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("removeFromSegment", { name: segment.name })}
                        disabled={change.isPending}
                        onClick={() => void remove(segment.id, segment.name)}
                      >
                        <UserMinus />
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : !memberships.data.incomplete ? (
              <p className="text-muted-foreground text-sm">{t("noMemberships")}</p>
            ) : null}
            {memberships.data.incomplete ? (
              <p className="text-muted-foreground text-sm">{t("incompleteMemberships")}</p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
