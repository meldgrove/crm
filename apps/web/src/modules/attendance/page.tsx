import { useId, useState } from "react";
import type { AttendanceOccurrence } from "@crm/shared/api/attendance";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { Badge } from "@meldgrove/ui/badge";
import { ErrorState, LoadingState, EmptyState } from "@meldgrove/ui/states";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldLabel, FieldError } from "@meldgrove/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { useT } from "@/i18n";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useTeams } from "@/modules/admin/api";
import { ApiError } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { messages } from "./messages";
import { useAttendance, useSave } from "./api";
import { SourceCard } from "./source-card";
import { CorrectLink, Review } from "./review";

function Occurrence({ row, events }: { row: AttendanceOccurrence; events: AttendanceOccurrence[] }) {
  const t = useT(messages);
  const formatter = useFormatter();
  const superadmin = useHasRole("superadmin");
  const teams = useTeams();
  const save = useSave();
  const id = useId();
  const [title, setTitle] = useState(row.title ?? "");
  const [audience, setAudience] = useState(
    row.audience === "team" ? (row.teamId ?? "hidden") : (row.audience ?? "hidden"),
  );
  const [pair, setPair] = useState(row.eventOccurrenceId ?? "none");
  const [review, setReview] = useState(false);
  const fields = save.error instanceof ApiError ? save.error.fields : undefined;
  const hidden = audience === "hidden";
  const team = !hidden && audience !== "admins";
  return (
    <Card className="min-w-0">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="outline">{t(row.provider)}</Badge>
          <span>{formatter.dateTime(row.occurredAt)}</span>
          <Badge variant="secondary">{t("pending", { count: row.pending })}</Badge>
          <Badge variant="secondary">{t("linked", { count: row.linked })}</Badge>
        </div>
        <CardTitle className="break-words">{row.title ?? t("hidden")}</CardTitle>
        <p className="text-muted-foreground break-all font-mono text-xs">
          {row.meetingId ? row.meetingId + " · " : ""}
          {row.ref}
        </p>
        {row.issue ? <p className="text-destructive text-sm">{t(row.issue)}</p> : null}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({
              action: "approve",
              id: row.id,
              version: row.version,
              title: hidden ? null : title.trim(),
              audience: hidden ? null : team ? "team" : "admins",
              teamId: team ? audience : null,
              eventOccurrenceId: pair === "none" ? null : pair,
            });
          }}
        >
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={id}>{t("approvedTitle")}</FieldLabel>
              <Input
                id={id}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
                required={!hidden}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={id + "audience"}>{t("audience")}</FieldLabel>
              <Select value={audience} onValueChange={setAudience}>
                <SelectTrigger id={id + "audience"} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="hidden">{t("hidden")}</SelectItem>
                  <SelectItem value="admins">{t("admins")}</SelectItem>
                  {teams.data
                    ?.filter((team) => !team.archived)
                    .map((team) => (
                      <SelectItem key={team.id} value={team.id}>
                        {t("team")} · {team.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          {row.provider === "zoom" && events.length > 0 ? (
            <Field>
              <FieldLabel htmlFor={id + "pair"}>{t("pair")}</FieldLabel>
              <Select value={pair} onValueChange={setPair}>
                <SelectTrigger id={id + "pair"} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("none")}</SelectItem>
                  {events.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.title ?? o.ref.slice(0, 8)} · {formatter.dateTime(o.occurredAt)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <FieldError>
            {Object.values(fields ?? {})
              .flat()
              .join(" ")}
          </FieldError>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={save.isPending || (!hidden && !title.trim())}>
              {t("save")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={row.pending === 0 && !review}
              aria-expanded={review}
              onClick={() => setReview(!review)}
            >
              {t("review")}
            </Button>
            {superadmin && row.provider === "zoom" ? (
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={() => save.mutate({ action: "retry", id: row.id })}
              >
                {t("retry")}
              </Button>
            ) : null}
            <Button asChild variant="link">
              <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer">
                {t("openSource")}
              </a>
            </Button>
          </div>
        </form>
        {row.linked > 0 ? <CorrectLink occurrenceId={row.id} /> : null}
        {review ? <Review occurrenceId={row.id} /> : null}
      </CardContent>
    </Card>
  );
}

export function AttendancePage() {
  const t = useT(messages);
  const data = useAttendance();
  const superadmin = useHasRole("superadmin");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(20);
  if (data.isPending) return <LoadingState />;
  if (loadFailed(data)) return <ErrorState error={data.error} onRetry={() => void data.refetch()} />;
  const { sources, occurrences } = data.data;
  const events = occurrences.filter((o) => o.provider === "event");
  const matches = occurrences.filter((o) =>
    [o.title, o.meetingId, o.ref, o.occurredAt.slice(0, 10)].some((x) =>
      x?.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  );
  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("intro")}
        actions={
          <Button variant="outline" disabled={data.isFetching} onClick={() => void data.refetch()}>
            {t("refresh")}
          </Button>
        }
      />
      {superadmin && (
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          {(["event", "zoom"] as const).map((provider) => {
            const source = sources.find((s) => s.provider === provider);
            if (provider === "event" && !source) return null;
            return (
              <SourceCard key={provider + (source?.account ?? "")} provider={provider} source={source} />
            );
          })}
        </div>
      )}
      <section className="grid min-w-0 gap-3">
        <h2 className="text-lg font-semibold">{t("occurrences")}</h2>
        <p className="text-muted-foreground text-sm">
          {t("pairedHelp")} {t("privacy")}
        </p>
        {!occurrences.length ? (
          <EmptyState title={t("noOccurrences")} description={t("loadingHelp")} />
        ) : (
          <>
            <Input
              type="search"
              aria-label={t("search")}
              placeholder={t("search")}
              value={filter}
              onChange={(e) => {
                setLimit(20);
                setFilter(e.target.value);
              }}
            />
            {matches.slice(0, limit).map((row) => (
              <Occurrence key={row.id + "-" + row.version} row={row} events={events} />
            ))}
            {matches.length > limit ? (
              <Button variant="outline" onClick={() => setLimit(limit + 20)}>
                {t("more")}
              </Button>
            ) : null}
          </>
        )}
      </section>
    </Page>
  );
}
