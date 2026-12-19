import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  extraLimit,
  hubSpotPageSize,
  hubSpotScopes,
  hubSpotObjects,
  type HubSpotCatalog,
  type HubSpotRun,
  type HubSpotReport,
  type HubSpotStart,
  type HubSpotObject,
} from "@crm/shared/api/hubspot";
import { Button } from "@meldgrove/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@meldgrove/ui/card";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Label } from "@meldgrove/ui/label";
import { Input } from "@meldgrove/ui/input";
import { Spinner } from "@meldgrove/ui/spinner";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { api, ApiError, errorMessage, saveFile } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { hubSpotMessages } from "./messages";

function Properties({
  object,
  items,
  selected,
  onChange,
}: {
  object: HubSpotObject;
  items: HubSpotCatalog[HubSpotObject];
  selected: string[];
  onChange: (names: string[]) => void;
}) {
  const t = useT(hubSpotMessages);
  const tc = useT(common);
  const format = useFormatter();
  const [query, setQuery] = useState("");
  const filtered = items.filter((p) =>
    `${p.label} ${p.name}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const search = t(`search_${object}`);
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">
        {t(object)} · {t("selected", { count: format.number(selected.length) })}
      </legend>
      <Input
        type="search"
        aria-label={search}
        placeholder={search}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="max-h-52 overflow-y-auto rounded-md border p-2">
        {filtered.length === 0 && <p className="text-muted-foreground text-sm">{tc("noResults")}</p>}
        {filtered.map(({ name, label }) => {
          const checked = selected.includes(name);
          return (
            <Label key={name} className="flex items-start gap-2 rounded-sm p-2 hover:bg-muted">
              <Checkbox
                checked={checked}
                disabled={!checked && selected.length >= extraLimit}
                onCheckedChange={(value) =>
                  onChange(value === true ? [...selected, name] : selected.filter((n) => n !== name))
                }
              />
              <span className="min-w-0 break-words">
                {label}
                <span className="text-muted-foreground mt-1 block break-all text-xs font-normal">{name}</span>
              </span>
            </Label>
          );
        })}
      </div>
    </fieldset>
  );
}

function Setup({ close, started }: { close: () => void; started: (run: HubSpotRun) => void }) {
  const t = useT(hubSpotMessages);
  const tc = useT(common);
  const format = useFormatter();
  const [token, setToken] = useState("");
  const [catalog, setCatalog] = useState<HubSpotCatalog>();
  const [selection, setSelection] = useState<Record<HubSpotObject, string[]>>({
    contacts: [],
    companies: [],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (!catalog) setCatalog(await api.post<HubSpotCatalog>("/hubspot/properties", { token }));
      else {
        const input: HubSpotStart = { token, hubId: catalog.hubId, ...selection };
        started(await api.post<HubSpotRun>("/hubspot/imports", input));
      }
    } catch (err) {
      const fields = err instanceof ApiError && err.fields ? Object.values(err.fields).flat() : [];
      setError(fields.join(" ") || errorMessage(err));
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="flex flex-col gap-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {catalog ? (
        <>
          <h3 className="font-medium">{t("account", { id: catalog.hubId })}</h3>
          <p>{t("standard", { limit: format.number(extraLimit) })}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {hubSpotObjects.map((object) => (
              <Properties
                key={object}
                object={object}
                items={catalog[object]}
                selected={selection[object]}
                onChange={(names) => setSelection({ ...selection, [object]: names })}
              />
            ))}
          </div>
          <p>{t("behavior")}</p>
          <p>{t("preferences")}</p>
        </>
      ) : (
        <>
          <p>{t("permissions")}</p>
          <ul className="flex flex-wrap gap-2">
            {hubSpotScopes.map((scope) => (
              <li key={scope} className="bg-muted break-all rounded px-2 py-1 font-mono text-xs">
                {scope}
              </li>
            ))}
          </ul>
          <div className="grid max-w-lg gap-2">
            <Label htmlFor="hubspot-token">{t("token")}</Label>
            <Input
              id="hubspot-token"
              autoComplete="off"
              type="password"
              value={token}
              disabled={busy}
              onChange={(event) => setToken(event.target.value)}
              required
            />
            <p className="text-muted-foreground text-xs">{t("privacy")}</p>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !token.trim()} type="submit" className="h-auto whitespace-normal">
          {busy && <Spinner />}
          {t(catalog ? "start" : "connect")}
        </Button>
        {catalog && (
          <Button
            disabled={busy}
            type="button"
            variant="outline"
            onClick={() => {
              setCatalog(undefined);
              setSelection({ companies: [], contacts: [] });
              setError("");
            }}
          >
            {tc("back")}
          </Button>
        )}
        <Button variant="ghost" disabled={busy} type="button" onClick={close}>
          {tc("cancel")}
        </Button>
      </div>
    </form>
  );
}

function Review({ run, page, setPage }: { run: HubSpotRun; page: number; setPage: (page: number) => void }) {
  const t = useT(hubSpotMessages);
  const tc = useT(common);
  const format = useFormatter();
  return (
    <section className="grid gap-2 text-sm">
      <h3 className="font-medium">{t("review")}</h3>
      <p className="text-muted-foreground">{t("instructions")}</p>
      <ul className="divide-y">
        {run.issues.map((issue) => {
          const company = issue.object === "companies";
          return (
            <li key={issue.object + issue.sourceId} className="flex flex-wrap gap-2 py-2">
              <a
                className="underline"
                target="_blank"
                rel="noreferrer"
                href={`https://app.hubspot.com/contacts/${run.hubId}/record/${company ? "0-2" : "0-1"}/${issue.sourceId}`}
              >
                {t(company ? "company" : "contact", { id: issue.sourceId })}
              </a>
              <span className="break-all">
                {t(issue.reason)} {issue.fields.join(", ")}
              </span>
              {issue.candidates.map((id, index) => (
                <Link
                  key={id}
                  target="_blank"
                  rel="noopener"
                  className="underline"
                  to={company ? "/organizations/$id" : "/contacts/$id"}
                  params={{ id }}
                >
                  {t("record", { number: format.number(index + 1) })}
                </Link>
              ))}
            </li>
          );
        })}
      </ul>
      {run.review > hubSpotPageSize && (
        <div className="flex gap-2">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {tc("back")}
          </Button>
          <Button
            variant="outline"
            disabled={page * hubSpotPageSize >= run.review}
            onClick={() => setPage(page + 1)}
          >
            {tc("next")}
          </Button>
        </div>
      )}
    </section>
  );
}

const active = (run: HubSpotRun | null | undefined) =>
  run?.stage === "companies" || run?.stage === "contacts";
const key = ["imports", "hubspot"] as const;

function Report({ run }: { run: HubSpotRun }) {
  const t = useT(hubSpotMessages);
  const format = useFormatter();
  const [busy, setBusy] = useState(false);
  const summary = run.reconciliation;
  if (!summary) return null;
  async function download() {
    setBusy(true);
    try {
      const parts: BlobPart[] = [
        JSON.stringify({
          id: run.id,
          hubId: run.hubId,
          stage: run.stage,
          started: run.started,
          summary,
        }).slice(0, -1),
        ',"rows":[',
      ];
      for (let page = 1; ; page++) {
        const data = await api.get<HubSpotReport>(`/hubspot/imports/${run.id}/report`, { page });
        if (page > 1) parts.push(",");
        parts.push(JSON.stringify(data.rows).slice(1, -1));
        if (!data.more) break;
      }
      parts.push("]}");
      saveFile(new Blob(parts, { type: "application/json" }), `hubspot-${run.id}.json`);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-1">
      {hubSpotObjects.map((key) => {
        const { created, matched, skipped, duplicates } = summary[key];
        return (
          <p key={key}>
            <strong>{t(key)}</strong>
            {" · "}
            {t("breakdown", {
              total: format.number(created + matched + skipped),
              created: format.number(created),
              matched: format.number(matched),
              skipped: format.number(skipped),
              duplicates: format.number(duplicates),
            })}
          </p>
        );
      })}
      <p>{t("suppressed", { count: format.number(summary.contacts.suppressed) })}</p>
      {!active(run) && (
        <Button
          className="mt-1 h-auto justify-self-start whitespace-normal"
          variant="outline"
          disabled={busy}
          onClick={() => void download()}
        >
          {busy && <Spinner />}
          {t("report")}
        </Button>
      )}
    </div>
  );
}

export function HubSpotImport() {
  const t = useT(hubSpotMessages);
  const format = useFormatter();
  const client = useQueryClient();
  const [setup, setSetup] = useState(false);
  const [page, setPage] = useState(1);
  const status = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => api.get<HubSpotRun | null>("/hubspot/imports/latest", { page }, signal),
    refetchInterval: (query) => (active(query.state.data) ? 2500 : false),
    staleTime: 0,
  });
  const run = status.data;
  useEffect(() => {
    if (run?.id)
      for (const domain of ["contacts", "organizations", "metadata"])
        void client.invalidateQueries({ queryKey: [domain] });
  }, [client, run?.id, run?.stage]);
  async function stop(id: string) {
    try {
      await api.post(`/hubspot/imports/${id}/stop`);
      toast.success(t("stage_stopped"));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      void client.invalidateQueries({ queryKey: key });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("title")}</h2>
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-4">
        {status.isPending ? (
          <LoadingState />
        ) : loadFailed(status) ? (
          <ErrorState error={status.error} onRetry={() => void status.refetch()} />
        ) : (
          <>
            {run && (
              <div className="grid w-full gap-2 text-sm">
                <p className="text-muted-foreground">
                  {t("account", { id: run.hubId })} · {format.dateTime(run.started)}
                </p>
                <div role="status" className="flex flex-wrap items-center gap-2">
                  {active(run) && !run.waitingSince && <Spinner />}
                  <strong>{t(run.waitingSince ? "waiting" : `stage_${run.stage}`)}</strong>
                  <span>
                    {t("counts", {
                      created: format.number(run.created),
                      matched: format.number(run.matched),
                      review: format.number(run.review),
                    })}
                  </span>
                </div>
                <Report run={run} />
                {run.review > 0 && <Review run={run} page={page} setPage={setPage} />}
              </div>
            )}
            {active(run) && run ? (
              <>
                {run.waitingSince && <p className="text-sm">{t("waitingText")}</p>}
                <p className="text-muted-foreground text-sm">{t("progress")}</p>
                <Button variant="outline" onClick={() => void stop(run.id)}>
                  {t("stop")}
                </Button>
              </>
            ) : setup ? (
              <Setup
                close={() => setSetup(false)}
                started={(result) => {
                  setSetup(false);
                  setPage(1);
                  client.setQueryData([...key, 1], result);
                  void client.invalidateQueries({ queryKey: key });
                  toast.success(t("started"));
                }}
              />
            ) : (
              <Button onClick={() => setSetup(true)}>{t("setup")}</Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
