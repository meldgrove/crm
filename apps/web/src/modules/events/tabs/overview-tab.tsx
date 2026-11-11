import { ExternalLink, Copy } from "lucide-react";
import type { Event } from "@crm/shared/api/events";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { AttributionLine } from "@/components/records/attribution-line";
import { useFieldCatalog } from "@/components/records/hooks";
import { PropertiesPanel, RecordFields } from "@/components/records/properties-panel";
import { ErrorState, LoadingState } from "@/components/states";
import { useLocale, useT } from "@/i18n";
import { detailValues } from "@/lib/records";
import { richTextClass } from "@/components/rich-text-editor";
import { eventMessages } from "../messages";
import { RegistrationStateBadge, RegistrationStatusBadge } from "../badges";
import { formatEventWhen, formatInZone } from "../format";
import { useCopyLink } from "../use-copy-link";

/** Inline-editable core fields shown on the overview. */
const DETAIL_FIELDS = [
  "eventType",
  "locationName",
  "capacity",
  "registrationOpen",
  "isListed",
  "ownerId",
  "teamId",
  "tags",
];

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

export function OverviewTab({ event }: { event: Event }) {
  const t = useT(eventMessages);
  const locale = useLocale();
  const copy = useCopyLink();
  const catalog = useFieldCatalog("event");
  const values = detailValues(event);
  const editable = { id: event.id, version: event.version, access: event.access, values };
  const detailFields = DETAIL_FIELDS.flatMap(
    (key) => catalog.data?.fields.find((field) => field.key === key) ?? [],
  );
  const where = [event.locationName, event.locationAddress].filter(Boolean).join(", ");
  const statuses = ["registered", "attended", "waitlisted", "pending", "cancelled", "no_show"] as const;

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>{t("keyFacts")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <Fact label={t("when")}>{formatEventWhen(event, locale)}</Fact>
              <Fact label={t("where")}>
                {where ||
                  (event.isOnline ? (
                    t("online")
                  ) : (
                    <span className="text-muted-foreground">{t("noLocation")}</span>
                  ))}
                {event.isOnline && event.onlineUrl ? (
                  <a
                    href={event.onlineUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="block truncate underline"
                  >
                    {event.onlineUrl}
                  </a>
                ) : null}
              </Fact>
              <Fact label={t("registration")}>
                <RegistrationStateBadge state={event.registrationState} />
              </Fact>
              <Fact label={t("places")}>
                {event.capacity !== null ? (
                  <div className="flex flex-col gap-1.5">
                    <span>
                      {t("placesOf", { taken: event.placesTaken, capacity: event.capacity })} ·{" "}
                      {t("placesLeft", { count: event.placesLeft ?? 0 })}
                    </span>
                    <Progress
                      value={Math.min(100, (event.placesTaken / event.capacity) * 100)}
                      aria-label={t("placesOf", { taken: event.placesTaken, capacity: event.capacity })}
                    />
                  </div>
                ) : (
                  t("placesUnlimited", { taken: event.placesTaken })
                )}
              </Fact>
              {event.registrationDeadline ? (
                <Fact label={t("deadline")}>
                  {formatInZone(event.registrationDeadline, event.timeZone, locale)} ({event.timeZone})
                </Fact>
              ) : null}
              <Fact label={t("registrations")}>
                {statuses.every((status) => event.counts[status] === 0) && event.counts.invited === 0 ? (
                  <span className="text-muted-foreground">{t("noRegistrations")}</span>
                ) : null}
                <ul className="flex flex-wrap gap-1.5">
                  {statuses
                    .filter((status) => event.counts[status] > 0)
                    .map((status) => (
                      <li key={status} className="flex items-center gap-1">
                        <RegistrationStatusBadge registration={{ status, invitedAt: null }} />
                        <span className="tabular-nums">{event.counts[status]}</span>
                      </li>
                    ))}
                  {event.counts.invited > 0 ? (
                    <li className="flex items-center gap-1">
                      <RegistrationStatusBadge
                        registration={{ status: "pending", invitedAt: event.createdAt }}
                      />
                      <span className="tabular-nums">{event.counts.invited}</span>
                    </li>
                  ) : null}
                </ul>
              </Fact>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("publicPage")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                readOnly
                value={event.publicUrl}
                aria-label={t("publicPage")}
                onFocus={(focus) => focus.target.select()}
              />
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => void copy(event.publicUrl)}>
                  <Copy />
                  {t("copyLink")}
                </Button>
                {event.status !== "draft" ? (
                  <Button asChild variant="outline">
                    <a href={event.publicUrl} target="_blank" rel="noreferrer">
                      <ExternalLink />
                      {t("openPage")}
                    </a>
                  </Button>
                ) : null}
              </div>
            </div>
            {event.status === "draft" ? (
              <p className="text-muted-foreground text-sm">{t("publicPageDraft")}</p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("description")}</CardTitle>
          </CardHeader>
          <CardContent>
            {event.summary ? <p className="mb-3 font-medium">{event.summary}</p> : null}
            {event.description ? (
              // Sanitized by the server when saved (rich-text subset).
              <div className={richTextClass} dangerouslySetInnerHTML={{ __html: event.description }} />
            ) : (
              <p className="text-muted-foreground text-sm">{t("noDescription")}</p>
            )}
          </CardContent>
        </Card>
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>{t("details")}</CardTitle>
          </CardHeader>
          <CardContent>
            {catalog.data ? (
              <RecordFields entityType="event" record={editable} fields={detailFields} />
            ) : catalog.isError ? (
              <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
            ) : (
              <LoadingState />
            )}
          </CardContent>
        </Card>
        {catalog.data ? (
          <PropertiesPanel entityType="event" record={editable} catalog={catalog.data} />
        ) : null}
        <AttributionLine
          createdBy={event.createdBy}
          createdAt={event.createdAt}
          updatedBy={event.updatedBy}
          updatedAt={event.updatedAt}
        />
      </div>
    </div>
  );
}
