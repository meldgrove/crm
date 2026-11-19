import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Download, ExternalLink, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { Update, UpdatesResponse, UpdaterStatus } from "@crm/shared/api/updates";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { isAccessError, useCheckUpdates, useInstallUpdate, useStatusStopped, useUpdates } from "./api";
import { messages } from "./messages";
import {
  answerInstall,
  buttonState,
  canInstall,
  failureOf,
  followStatus,
  hasPanel,
  ignoreInstall,
  installOutcome,
  loadIgnored,
  loadPending,
  noteOutage,
  noteSummary,
  panelState,
  reconcileDeadline,
  replacedFailure,
  saveIgnored,
  savePending,
  startAttempt,
  unconfirmedEnd,
  type ButtonState,
  type Ignored,
  type PendingInstall,
} from "./state";

const RELOAD_DELAY_MS = 1_500;

/** Re-renders every `ms` while set, for times that pass without new data. */
function useNow(ms: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (ms === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

/** The version the CRM runs: its own, else what the updater considers installed. */
function runningVersion(response: UpdatesResponse | undefined) {
  return response?.app.version ?? response?.updater?.installed ?? null;
}

function StateIcon({ state }: { state: ButtonState }) {
  switch (state) {
    case "checking":
      return <RefreshCw className="motion-safe:animate-spin" />;
    case "installing":
      return <LoaderCircle className="motion-safe:animate-spin" />;
    case "available":
    case "attention":
      return (
        <>
          <Download />
          <span
            aria-hidden
            className={cn(
              "ring-background absolute top-1 right-1 size-2 rounded-full ring-2",
              state === "available" ? "bg-primary" : "bg-warning",
            )}
          />
        </>
      );
    case "failed":
      return <TriangleAlert className="text-destructive" />;
    case "unreachable":
      return <RefreshCw className="text-muted-foreground opacity-60" />;
    default:
      return <RefreshCw className="text-muted-foreground" />;
  }
}

function ReleaseNotesLink({ url }: { url: string | null }) {
  const t = useT(messages);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="text-primary inline-flex w-fit items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
    >
      {t("releaseNotes")}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}

const DEPLOYMENT_GUIDE = "https://github.com/meldgrove/crm/blob/main/docs/deployment.md#automatic-updates";

/** In mode off, in place of the install buttons: nothing can install from here. */
function OffNote() {
  const t = useT(messages);
  const [before, after] = t("offText").split("{guide}");
  return (
    <p className="text-muted-foreground text-sm">
      {before}
      <a
        href={DEPLOYMENT_GUIDE}
        target="_blank"
        rel="noreferrer"
        className="text-primary font-medium underline-offset-4 hover:underline"
      >
        {t("deploymentGuide")}
      </a>
      {after}
    </p>
  );
}

/** In place of "Install anyway…" where the platform's image tag decides: change the tag there. */
function LockedNote({ version }: { version: string }) {
  const t = useT(messages);
  return <p className="text-muted-foreground text-sm">{t("attentionLocked", { app: t("app"), version })}</p>;
}

/** Version, age, preview badge and the change titles of an update. */
function UpdateSummary({ update }: { update: Update }) {
  const t = useT(messages);
  const format = useFormatter();
  const { notes, more } = noteSummary(update);
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
        <span className="font-medium">{update.version}</span>
        {update.publishedAt ? (
          <span className="text-muted-foreground" title={format.dateTime(update.publishedAt)}>
            · {format.relative(update.publishedAt)}
          </span>
        ) : null}
        {update.preview ? <Badge variant="secondary">{t("preview")}</Badge> : null}
      </p>
      {notes.length > 0 ? (
        <ul className="grid list-disc gap-1 pl-4 text-sm">
          {notes.map((note, index) => (
            <li key={index} className="break-words">
              {note}
            </li>
          ))}
          {more > 0 ? (
            <li className="text-muted-foreground list-none">{t("moreChanges", { n: more, count: more })}</li>
          ) : null}
        </ul>
      ) : null}
    </>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <h2 className="text-sm font-semibold break-words">{children}</h2>;
}

/** In a newer offer: the failure it took the place of. */
function ReplacedFailure({ failure }: { failure: { version: string; message: string | null } | null }) {
  const t = useT(messages);
  if (!failure) return null;
  return (
    <p className="text-destructive text-sm break-words">
      {failure.message
        ? t("failedLine", { version: failure.version, message: failure.message })
        : t("failed", { version: failure.version })}
    </p>
  );
}

type PanelProps = {
  state: Exclude<ButtonState, "checking">;
  /** Undefined or without status only while following an installation (the CRM restarts). */
  response: UpdatesResponse | undefined;
  status: UpdaterStatus | null;
  pending: PendingInstall | null;
  /** This page follows the installation and reloads when it is done (polling did not stop). */
  waiting: boolean;
  recent: UpdaterStatus["last"];
  restarting: boolean;
  slow: boolean;
  checking: boolean;
  now: number;
  onInstall: (update: Update, anyway: boolean) => void;
  onCheck: () => void;
  onStopWaiting: () => void;
};

/** The popover's content for the button's state, with the footer every state shares. */
function UpdatePanel(props: PanelProps) {
  const t = useT(messages);
  const format = useFormatter();
  const { state, status } = props;
  const running = runningVersion(props.response);
  const failure = failureOf(props.response, props.recent);
  const replaced = replacedFailure(props.response, props.recent);
  const update = status?.available ?? status?.attention;
  // Mode off: the popover shows the update, but nothing can install from here.
  const installable = status?.mode !== "off";
  let body: ReactNode = null;

  // Only a followed installation shows without a status (the CRM restarts).
  if (state === "installing") {
    const version = props.pending?.version ?? status?.installing?.version ?? "";
    const stage = status?.installing?.version === version ? status.installing.stage : null;
    body = (
      <>
        <Title>{t("installing", { version })}</Title>
        {props.restarting ? (
          <p className="text-sm">{t("restarting")}</p>
        ) : stage && stage !== "requested" ? (
          <p className="text-sm">{t(`stage_${stage}`, { version: status?.installed ?? running ?? "" })}</p>
        ) : null}
        {props.waiting ? (
          <p className="text-muted-foreground text-sm">{t("restarts", { app: t("app") })}</p>
        ) : null}
        {props.slow ? (
          <>
            <p role="alert" className="text-destructive text-sm break-words">
              {t("slow")}
            </p>
            <Button size="sm" variant="outline" className="w-full" onClick={props.onStopWaiting}>
              {t("stopWaiting")}
            </Button>
          </>
        ) : null}
      </>
    );
  } else if (!status) {
    // Every other state has a status (hasPanel).
  } else if (state === "failed" && failure) {
    const offer = failure.offer;
    body = (
      <>
        <Title>{t("failed", { version: failure.version })}</Title>
        {failure.message ? <p className="text-destructive text-sm break-words">{failure.message}</p> : null}
        {running ? (
          <p className="text-muted-foreground text-sm">{t("stillRunning", { version: running })}</p>
        ) : null}
        {!installable ? (
          <OffNote />
        ) : offer && canInstall(status, offer) ? (
          <Button
            size="sm"
            className="w-full"
            onClick={() => props.onInstall(offer, offer === status.attention)}
          >
            {t("tryAgain")}
          </Button>
        ) : offer ? (
          <LockedNote version={offer.version} />
        ) : null}
      </>
    );
  } else if (state === "available" && status.available) {
    const available = status.available;
    const installsAt = available.installsAt;
    body = (
      <>
        <Title>{t("available")}</Title>
        <UpdateSummary update={available} />
        <ReplacedFailure failure={replaced} />
        <ReleaseNotesLink url={available.url} />
        {!installable ? (
          <OffNote />
        ) : (
          <>
            {installsAt ? (
              <p className="text-muted-foreground text-sm">
                {new Date(installsAt).getTime() > props.now
                  ? t("installsOn", { date: format.dateTime(installsAt) })
                  : t("installsNextCheck")}
              </p>
            ) : null}
            <Button size="sm" className="w-full" onClick={() => props.onInstall(available, false)}>
              {t("installNow")}
            </Button>
          </>
        )}
      </>
    );
  } else if (state === "attention" && status.attention) {
    const attention = status.attention;
    body = (
      <>
        <Title>{t("attention", { version: attention.version })}</Title>
        <p className="text-sm">{t("attentionText")}</p>
        <ReplacedFailure failure={replaced} />
        <ReleaseNotesLink url={attention.url} />
        {!installable ? (
          <OffNote />
        ) : canInstall(status, attention) ? (
          <Button
            size="sm"
            variant="outline"
            className="w-full"
            onClick={() => props.onInstall(attention, true)}
          >
            {t("installAnyway")}
          </Button>
        ) : (
          <LockedNote version={attention.version} />
        )}
      </>
    );
  } else if (update) {
    body = <UpdateSummary update={update} />;
  }

  if (!status) return <div className="grid gap-3">{body}</div>;
  return (
    <div className="grid gap-3">
      {body}
      <div className={cn("text-muted-foreground grid gap-1 text-xs", body ? "border-t pt-3" : null)}>
        <p>
          {t("installedFooter", {
            version: running ?? t("development"),
            channel: t(status.channel),
          })}
        </p>
        <p className="flex flex-wrap items-center gap-x-2">
          <span aria-live="polite">
            {props.checking
              ? t("checking")
              : status.checkedAt
                ? t("checked", { time: format.relative(status.checkedAt) })
                : t("notChecked")}
          </span>
          {state !== "installing" && !props.checking ? (
            <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={props.onCheck}>
              {t("checkNow")}
            </Button>
          ) : null}
        </p>
        {status.error ? (
          <p className="text-destructive break-words">{t("checkFailed", { error: status.error })}</p>
        ) : null}
      </div>
    </div>
  );
}

/** Asks before an installation; for a release with upgrade steps, names its release notes. */
function ConfirmInstall(props: {
  target: { update: Update; anyway: boolean } | null;
  onCancel: () => void;
  onConfirm: (update: Update) => void;
}) {
  const t = useT(messages);
  const c = useT(common);
  const target = props.target;
  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => (open ? undefined : props.onCancel())}>
      <AlertDialogContent>
        {target ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {target.anyway
                  ? t("confirmAnywayTitle", { version: target.update.version })
                  : t("confirmTitle", { version: target.update.version })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {target.anyway ? `${t("confirmAnywayText", { app: t("app") })} ` : null}
                {t("confirmText", { app: t("app") })}
              </AlertDialogDescription>
              {target.anyway ? <ReleaseNotesLink url={target.update.url} /> : null}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{c("cancel")}</AlertDialogCancel>
              <AlertDialogAction
                variant={target.anyway ? "destructive" : "default"}
                onClick={() => props.onConfirm(target.update)}
              >
                {t("install")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The update button in the header (administrators only): shows whether an
 * update is available, checks on click, installs on request, follows the
 * installation through the restart and reloads the page when the new
 * version answers.
 */
export function UpdateButton() {
  const isAdmin = useHasRole("admin");
  return isAdmin ? <AdminUpdateButton /> : null;
}

function AdminUpdateButton() {
  const t = useT(messages);
  const [pending, setPendingState] = useState<PendingInstall | null>(loadPending);
  // The followed installation as of now, for answers that arrive later.
  const pendingRef = useRef(pending);
  const setPending = useCallback((next: PendingInstall | null) => {
    pendingRef.current = next;
    savePending(next);
    setPendingState(next);
  }, []);
  // The failed result of an installation this tab followed, shown until the next one.
  const [recent, setRecent] = useState<UpdaterStatus["last"]>(null);
  // An installation the administrator stopped waiting for: not adopted again.
  const [ignored, setIgnoredState] = useState<Ignored | null>(loadIgnored);
  const setIgnored = (next: Ignored | null) => {
    saveIgnored(next);
    setIgnoredState(next);
  };
  const [reloading, setReloading] = useState(false);
  // An unconfirmed attempt is reconciled with the status until 60 s after it started, and at
  // least 10 s after this page started.
  const [pageStart] = useState(() => Date.now());
  const deadline = reconcileDeadline(pending, pageStart);
  const query = useUpdates({ waiting: pending !== null, deadline });
  // 401, 403 or a sign-in redirect stopped every automatic status request of the page.
  const stopped = useStatusStopped();
  const check = useCheckUpdates();
  const install = useInstallUpdate();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ update: Update; anyway: boolean } | null>(null);
  const now = useNow(pending ? 5_000 : 60_000);
  const response = query.data;
  const status = response?.updater ?? null;
  const checking = check.isPending || Boolean(status?.checking);
  const state = buttonState(response, { checking, pending, recent });
  const shown = panelState(response, pending, recent);
  const panel = hasPanel(shown, response, pending);
  // A status answer received after the followed installation started; none after a failed poll.
  const fresh =
    !query.isError && response && (!pending || query.dataUpdatedAt >= pending.startedAt)
      ? response
      : undefined;
  // While following, a failed poll (network error, timeout, 5xx) or a missing update service means
  // a restart; 401, 403 and sign-in redirects stop polling instead and keep the installation for
  // the next page load.
  const pollFailed =
    pending !== null &&
    query.isError &&
    !isAccessError(query.error) &&
    query.errorUpdatedAt >= pending.startedAt;
  const pollError = pollFailed ? errorMessage(query.error) : null;
  const restarting = pollFailed || (pending !== null && fresh !== undefined && !fresh.updater);
  const outcome = pending ? installOutcome(pending, fresh, now) : null;

  // A failed poll is an observed outage (answers without status count in followStatus).
  useEffect(() => {
    if (!pending || pollError === null) return;
    const next = noteOutage(pending, pollError);
    if (next !== pending) setPending(next);
  }, [pending, pollError, setPending]);

  // Nothing left to show (installed elsewhere, or a check found nothing): close, so that a
  // later update does not open the popover by itself.
  useEffect(() => {
    if (!panel) setOpen(false);
  }, [panel]);

  // Follow what fresh statuses report: confirm this tab's attempt, adopt a reported
  // installation, and end it once the result is known.
  useEffect(() => {
    // Not on an outdated render (React runs effects twice in development).
    if (!fresh || pending !== pendingRef.current) return;
    const followed = followStatus(pending, fresh, Date.now(), ignored);
    if (!followed) return;
    const result = installOutcome(followed, fresh, Date.now());
    if (result === "done") {
      setPending(null);
      toast.success(t("updated", { version: followed.version }));
      setReloading(true);
    } else if (result === "failed") {
      setPending(null);
      setRecent(fresh.updater?.last ?? null);
      setOpen(true);
    } else if (followed !== pending) {
      setPending(followed);
    }
  }, [fresh, pending, ignored, now, setPending, t]);

  // An unconfirmed attempt ends at its deadline on a timer of its own, armed from its start as the
  // button mounts, whatever the polls do (failing, stalled, or paused while offline); not while
  // 401, 403 or a sign-in redirect stopped polling on this page (kept for a later page load).
  useEffect(() => {
    if (deadline === null || stopped) return;
    const timer = window.setTimeout(
      () => {
        const current = pendingRef.current;
        if (!current || reconcileDeadline(current, pageStart) !== deadline) return;
        setPending(null);
        const end = unconfirmedEnd(current);
        toast.error(t(end.message), { description: end.detail ?? undefined });
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [deadline, pageStart, stopped, setPending, t]);

  // Reload once the new version answers; not after the button is gone.
  useEffect(() => {
    if (!reloading) return;
    const timer = window.setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [reloading]);

  const runCheck = async () => {
    try {
      const result = await check.mutateAsync();
      const next = panelState(result, null);
      if (next === "available" || next === "attention" || next === "failed" || next === "installing") {
        setOpen(true);
      } else if (result.updater?.error) {
        toast.error(t("checkFailed", { error: result.updater.error }));
      } else if (next === "current") {
        const version = runningVersion(result);
        toast.success(version ? t("upToDateVersion", { version }) : t("upToDate"));
      } else if (next === "unreachable") toast.error(result.error ?? t("unreachable"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const runInstall = async (update: Update) => {
    setConfirm(null);
    setRecent(null);
    // Remembered before the request, so a restart before its answer keeps following it.
    const attempt = startAttempt(update.version, query.data, Date.now());
    setPending(attempt);
    setOpen(true);
    const answer = await install.mutateAsync(update.version);
    const current = pendingRef.current;
    // A status may have settled it meanwhile (or another installation took its place).
    if (current?.version !== attempt.version || current.startedAt !== attempt.startedAt) return;
    const next = answerInstall(current, answer, Date.now());
    setPending(next.pending);
    if (next.error) toast.error(next.error);
  };

  // Leaves the installation alone by the identity stored on the attempt, also while no status is there.
  const stopWaiting = () => {
    if (pending) setIgnored(ignoreInstall(pending));
    setPending(null);
  };

  const onOpenChange = (next: boolean) => {
    if (!next) return setOpen(false);
    if (panel) return setOpen(true);
    if (state === "current" || state === "off" || state === "unreachable") void runCheck();
  };

  const running = runningVersion(response);
  const failure = failureOf(response, recent);
  const label: Record<ButtonState, string> = {
    loading: t("checkForUpdates"),
    unreachable: t("unreachable"),
    installing: restarting
      ? t("restarting")
      : t("installing", { version: pending?.version ?? status?.installing?.version ?? "" }),
    checking: t("checking"),
    off: t("off"),
    failed: t("failed", { version: failure?.version ?? "" }),
    available: `${t("available")} · ${status?.available?.version ?? ""}`,
    attention: t("attention", { version: status?.attention?.version ?? "" }),
    current: running ? t("upToDateVersion", { version: running }) : t("upToDate"),
  };

  return (
    <>
      <Popover open={open && panel} onOpenChange={onOpenChange}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="relative rounded-full"
                aria-label={label[state]}
                data-update-state={state}
              >
                <StateIcon state={state} />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label[state]}</TooltipContent>
        </Tooltip>
        <PopoverContent align="end" className="w-[min(20rem,calc(100vw-1.5rem))]">
          {panel ? (
            <UpdatePanel
              state={shown}
              response={response}
              status={status}
              pending={pending}
              waiting={pending !== null && !stopped}
              recent={recent}
              restarting={restarting}
              slow={outcome === "slow"}
              checking={checking}
              now={now}
              onInstall={(update, anyway) => {
                setOpen(false);
                setConfirm({ update, anyway });
              }}
              onCheck={() => void runCheck()}
              onStopWaiting={stopWaiting}
            />
          ) : null}
        </PopoverContent>
      </Popover>
      <ConfirmInstall
        target={confirm}
        onCancel={() => setConfirm(null)}
        onConfirm={(update) => void runInstall(update)}
      />
    </>
  );
}
