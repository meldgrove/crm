import { useState, type ReactNode } from "react";
import { AlertTriangle, Pause, Play, RefreshCw } from "lucide-react";
import type { SystemStatus } from "@crm/shared/api/status";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useSystemStatus } from "../api";
import { statusMessages } from "../messages";
import { durationParts } from "../dates";

const REFRESH_MS = 15_000;

function Health({ ok }: { ok: boolean }) {
  const t = useT(statusMessages);
  return <Badge variant={ok ? "secondary" : "destructive"}>{ok ? t("ok") : t("problem")}</Badge>;
}

function Metric(props: { label: string; value: ReactNode; tone?: "danger" }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-muted-foreground text-xs">{props.label}</dt>
      <dd
        className={
          props.tone === "danger" ? "text-destructive text-2xl font-semibold" : "text-2xl font-semibold"
        }
      >
        {props.value}
      </dd>
    </div>
  );
}

function useDuration() {
  const t = useT(statusMessages);
  return (seconds: number) => {
    const { unit, count } = durationParts(seconds);
    return t(unit, { count });
  };
}

function Overview({ status }: { status: SystemStatus }) {
  const t = useT(statusMessages);
  const format = useFormatter();
  const duration = useDuration();
  const { database, worker, email, webhooks } = status;
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle>{t("database")}</CardTitle>
          <Health ok={database.ok} />
        </CardHeader>
        <CardContent className="grid gap-1 text-sm">
          <p className="text-2xl font-semibold">
            {database.latencyMs === null
              ? t("unavailable")
              : t("latency", { ms: format.number(database.latencyMs) })}
          </p>
          <p className="text-muted-foreground">
            {database.migrations === null
              ? t("unavailable")
              : t("migrations", { count: database.migrations })}
          </p>
          {status.backup && (
            <p className={status.backup.overdue ? "text-destructive" : undefined}>
              {status.backup.overdue === null
                ? t("unavailable")
                : t(status.backup.overdue ? "backupDue" : "backupOk", {
                    hours: format.number(status.backup.maxHours),
                  })}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle>{t("worker")}</CardTitle>
          <Health ok={worker.ok && worker.totals.failed === 0} />
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          {worker.stalled && <p className="text-destructive">{t("stalled")}</p>}
          <dl className="grid grid-cols-3 gap-2">
            <Metric label={t("pending")} value={format.number(worker.totals.pending)} />
            <Metric label={t("running")} value={format.number(worker.totals.running)} />
            <Metric
              label={t("failed")}
              value={format.number(worker.totals.failed)}
              tone={worker.totals.failed > 0 ? "danger" : undefined}
            />
          </dl>
          <p className="text-muted-foreground">
            {worker.oldestPendingSeconds !== null
              ? t("oldestPending", { age: duration(worker.oldestPendingSeconds) })
              : worker.totals.pending > 0
                ? t("scheduledLater")
                : t("noWaiting")}
          </p>
        </CardContent>
      </Card>
      <Card className="md:col-span-2 xl:col-span-1">
        <CardHeader>
          <CardTitle>{t("messages")}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-1 text-sm">
            {(
              [
                ["pendingEmails", email.pendingTransactional, false],
                ["failedEmails", email.failedTransactional, true],
                ["unclearEmails", email.unclearTransactional, true],
                ["failedMailing", email.failedMailing, true],
                ["failedInbound", email.failedInbound, true],
                ["pendingWebhooks", webhooks.pendingDeliveries, false],
                ["failedWebhooks", webhooks.failedDeliveries, true],
              ] as const
            ).map(([key, count, bad]) => (
              <div key={key} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{t(key)}</dt>
                <dd
                  className={bad && count > 0 ? "text-destructive font-medium tabular-nums" : "tabular-nums"}
                >
                  {format.number(count)}
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

function Queues({ status }: { status: SystemStatus }) {
  const t = useT(statusMessages);
  const format = useFormatter();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("queues")}</CardTitle>
      </CardHeader>
      <CardContent>
        {status.worker.queues.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noJobs")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("task")}</TableHead>
                <TableHead className="text-right">{t("pending")}</TableHead>
                <TableHead className="text-right">{t("running")}</TableHead>
                <TableHead className="text-right">{t("failed")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {status.worker.queues.map((queue) => (
                <TableRow key={queue.task}>
                  <TableCell className="font-mono text-xs">{queue.task}</TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(queue.pending)}</TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(queue.running)}</TableCell>
                  <TableCell
                    className={
                      queue.failed > 0
                        ? "text-destructive text-right tabular-nums"
                        : "text-right tabular-nums"
                    }
                  >
                    {format.number(queue.failed)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function Failures({ status }: { status: SystemStatus }) {
  const t = useT(statusMessages);
  const format = useFormatter();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("failures")}</CardTitle>
      </CardHeader>
      <CardContent>
        {status.worker.recentFailures.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noFailures")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("task")}</TableHead>
                <TableHead>{t("error")}</TableHead>
                <TableHead className="text-right">{t("attempts")}</TableHead>
                <TableHead>{t("when")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {status.worker.recentFailures.map((failure) => (
                <TableRow key={failure.id}>
                  <TableCell className="align-top">
                    <div className="font-mono text-xs">{failure.task}</div>
                    <Badge variant={failure.permanent ? "destructive" : "outline"} className="mt-1">
                      {failure.permanent ? t("permanent") : t("retrying")}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-md align-top font-mono text-xs break-words whitespace-pre-wrap">
                    {failure.lastError ?? "—"}
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">
                    {failure.attempts}/{failure.maxAttempts}
                  </TableCell>
                  <TableCell className="align-top whitespace-nowrap">
                    {format.dateTime(failure.updatedAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function Schedules({ status }: { status: SystemStatus }) {
  const t = useT(statusMessages);
  const format = useFormatter();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("schedules")}</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("task")}</TableHead>
              <TableHead>{t("schedule")}</TableHead>
              <TableHead>{t("lastRun")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {status.worker.schedules.map((schedule) => (
              <TableRow key={schedule.identifier}>
                <TableCell className="font-mono text-xs">{schedule.identifier}</TableCell>
                <TableCell className="font-mono text-xs">{schedule.match}</TableCell>
                <TableCell>
                  {schedule.lastExecution ? (
                    format.dateTime(schedule.lastExecution)
                  ) : (
                    <span className="text-muted-foreground">{t("neverRun")}</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Configuration({ status }: { status: SystemStatus }) {
  const t = useT(statusMessages);
  const config = status.configuration;
  const onOff = (value: boolean) => (value ? t("on") : t("off"));
  const setOrNot = (value: boolean) => (value ? t("set") : t("notSet"));
  const rows: [string, ReactNode][] = [
    [t("version"), status.version ? <code className="text-xs">{status.version}</code> : t("notSet")],
    [t("appUrl"), <code className="text-xs break-all">{config.appUrl}</code>],
    [t("publicUrl"), <code className="text-xs break-all">{config.publicUrl}</code>],
    [t("appRole"), <code className="text-xs">{config.appRole}</code>],
    [t("sso"), config.singleSignOn ? `${t("on")} (${config.singleSignOnName})` : t("off")],
    [t("passwordLogin"), onOff(config.passwordLogin)],
    [t("smtpFallback"), setOrNot(config.smtpFallback)],
    [t("mailFrom"), setOrNot(config.mailFrom)],
    [t("trustProxy"), onOff(config.trustProxy)],
    [
      t("retention"),
      config.auditRetentionDays === null
        ? t("keepForever")
        : t("retentionDays", { days: config.auditRetentionDays }),
    ],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("configuration")}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mb-2 sm:mb-0">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

/** Admin → Status: refreshes every 15 seconds while visible; pause and refresh now. */
export function StatusPage() {
  const t = useT(statusMessages);
  const format = useFormatter();
  const [paused, setPaused] = useState(false);
  const status = useSystemStatus({ refetchInterval: paused ? false : REFRESH_MS });
  const refreshing = status.isFetching;

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" aria-pressed={paused} onClick={() => setPaused(!paused)}>
              {paused ? <Play /> : <Pause />}
              {paused ? t("resume") : t("pause")}
            </Button>
            <Button variant="outline" disabled={refreshing} onClick={() => void status.refetch()}>
              <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined} />
              {t("refresh")}
            </Button>
          </>
        }
      />
      <div aria-live="polite" className="grid gap-2">
        {status.data && status.isError ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription>
              {t("stale", { time: format.dateTime(status.data.checkedAt) })}
            </AlertDescription>
          </Alert>
        ) : null}
        {status.data ? (
          <p className="text-muted-foreground text-sm">
            {t("checkedAt", { time: format.dateTime(status.data.checkedAt) })}
            {paused ? ` · ${t("paused")}` : null}
          </p>
        ) : null}
      </div>
      {status.data ? (
        <>
          <Overview status={status.data} />
          <div className="grid gap-4 xl:grid-cols-2">
            <Queues status={status.data} />
            <Schedules status={status.data} />
          </div>
          <Failures status={status.data} />
          <Configuration status={status.data} />
        </>
      ) : status.isError ? (
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <LoadingState />
      )}
    </Page>
  );
}
