import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { RelatedSectionProps } from "@/components/records/related-sections";
import { ErrorState, LoadingState } from "@/components/states";
import { useLocale, useT } from "@/i18n";
import { contactRegistrationsQuery } from "./api";
import { RegistrationStatusBadge } from "./badges";
import { formatEventWhen } from "./format";
import { eventMessages } from "./messages";

/** "Event registrations" on contact pages: the events (you can read) the contact registered for. */
export function ContactRegistrations({ entityId }: RelatedSectionProps) {
  const t = useT(eventMessages);
  const locale = useLocale();
  const registrations = useQuery(contactRegistrationsQuery(entityId));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("contactRegistrations")}</CardTitle>
      </CardHeader>
      <CardContent>
        {registrations.isPending ? (
          <LoadingState />
        ) : registrations.isError ? (
          <ErrorState error={registrations.error} onRetry={() => void registrations.refetch()} />
        ) : registrations.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("contactRegistrationsEmpty")}</p>
        ) : (
          <ul className="divide-y">
            {registrations.data.map((registration) => (
              <li
                key={registration.id}
                className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <Link
                    to="/events/$id"
                    params={{ id: registration.event.id }}
                    search={{ tab: "registrations" }}
                    className="font-medium hover:underline"
                  >
                    {registration.event.label}
                  </Link>
                  <p className="text-muted-foreground text-xs">
                    {formatEventWhen(
                      {
                        startAt: registration.eventStartAt,
                        endAt: null,
                        timeZone: registration.eventTimeZone,
                      },
                      locale,
                    )}
                  </p>
                </div>
                <RegistrationStatusBadge registration={registration} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
