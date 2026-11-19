import { useCallback, useEffect, useState, type ReactNode } from "react";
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
import { useCheckUpdates, useInstallUpdate, useUpdates } from "./api";
import { messages } from "./messages";
import {
  buttonState,
  failedUpdate,
  hasPanel,
  installOutcome,
  loadPending,
  noteSummary,
  panelState,
  pendingInstall,
  savePending,
  type ButtonState,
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

type PanelProps = {
  state: Exclude<ButtonState, "checking">;
  response: UpdatesResponse;
  status: UpdaterStatus;
  pending: PendingInstall | null;
  restarting: boolean;
  slow: boolean;
  checking: boolean;
  now: number;
  onInstall: (update: Update, anyway: boolean) => void;
  onCheck: () => void;
};

/** The popover's content for the button's state, with the footer every state shares. */
function UpdatePanel(props: PanelProps) {
  const t = useT(messages);
  const format = useFormatter();
  const { state, status } = props;
  const running = runningVersion(props.response);
  const failed = failedUpdate(props.response);
  const update = status.available ?? status.attention;
  // Mode off: the popover shows the update, but nothing can install from here.
  const installable = status.mode !== "off";
  let body: ReactNode = null;

  if (state === "installing") {
    const version = props.pending?.version ?? status.installing?.version ?? "";
    const stage = status.installing?.stage;
    body = (
      <>
        <Title>{t("installing", { version })}</Title>
        {props.restarting ? (
          <p className="text-sm">{t("restarting")}</p>
        ) : stage && stage !== "requested" ? (
          <p className="text-sm">{t(`stage_${stage}`, { version: status.installed ?? running ?? "" })}</p>
        ) : null}
        {props.pending ? (
          <p className="text-muted-foreground text-sm">{t("restarts", { app: t("app") })}</p>
        ) : null}
        {props.slow ? (
          <p role="alert" className="text-destructive text-sm break-words">
            {t("slow")}
          </p>
        ) : null}
      </>
    );
  } else if (state === "failed" && failed) {
    body = (
      <>
        <Title>{t("failed", { version: failed.version })}</Title>
        <p className="text-destructive text-sm break-words">{failed.failed ?? status.last?.message}</p>
        {running ? (
          <p className="text-muted-foreground text-sm">{t("stillRunning", { version: running })}</p>
        ) : null}
        {installable ? (
          <Button
            size="sm"
            className="w-full"
            onClick={() => props.onInstall(failed, failed !== status.available)}
          >
            {t("tryAgain")}
          </Button>
        ) : (
          <OffNote />
        )}
      </>
    );
  } else if (state === "available" && status.available) {
    const available = status.available;
    const installsAt = available.installsAt;
    body = (
      <>
        <Title>{t("available")}</Title>
        <UpdateSummary update={available} />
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
        <ReleaseNotesLink url={attention.url} />
        {!installable ? (
          <OffNote />
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="w-full"
            onClick={() => props.onInstall(attention, true)}
          >
            {t("installAnyway")}
          </Button>
        )}
      </>
    );
  } else if (update) {
    body = <UpdateSummary update={update} />;
  }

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
  const setPending = useCallback((next: PendingInstall | null) => {
    savePending(next);
    setPendingState(next);
  }, []);
  const query = useUpdates({ waiting: pending !== null });
  const check = useCheckUpdates();
  const install = useInstallUpdate();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ update: Update; anyway: boolean } | null>(null);
  const now = useNow(pending ? 5_000 : 60_000);
  const response = query.data;
  const status = response?.updater ?? null;
  const checking = check.isPending || Boolean(status?.checking);
  const state = buttonState(response, { checking, pending });
  const shown = panelState(response, pending);
  const panel = hasPanel(shown, response);
  // While waiting, a failed poll means the CRM restarts (network error, 502, 503).
  const restarting = pending !== null && query.isError;
  const outcome = pending ? installOutcome(pending, response, now) : null;

  useEffect(() => {
    if (pending && query.isError && !pending.outage) setPending({ ...pending, outage: true });
  }, [pending, query.isError, setPending]);

  // Nothing left to show (installed elsewhere, or a check found nothing): close, so that a
  // later update does not open the popover by itself.
  useEffect(() => {
    if (!panel) setOpen(false);
  }, [panel]);

  useEffect(() => {
    if (!pending || query.isError || !response) return;
    const result = installOutcome(pending, response, Date.now());
    if (result === "done") {
      setPending(null);
      toast.success(t("updated", { version: pending.version }));
      window.setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);
    } else if (result === "failed") {
      setPending(null);
      setOpen(true);
    }
  }, [pending, response, query.isError, setPending, t]);

  const runCheck = async () => {
    try {
      const result = await check.mutateAsync();
      const next = panelState(result, null);
      if (next === "available" || next === "attention" || next === "failed") setOpen(true);
      else if (next === "current") {
        const version = runningVersion(result);
        toast.success(version ? t("upToDateVersion", { version }) : t("upToDate"));
      } else if (next === "unreachable") toast.error(result.error ?? t("unreachable"));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const runInstall = async (update: Update) => {
    const before = query.data;
    setConfirm(null);
    if (!before) return;
    try {
      const result = await install.mutateAsync(update.version);
      if (!result.reachable || !result.updater) {
        toast.error(result.error ?? t("unreachable"));
        return;
      }
      setPending(pendingInstall(update.version, before, Date.now()));
      setOpen(true);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const onOpenChange = (next: boolean) => {
    if (!next) return setOpen(false);
    if (panel) return setOpen(true);
    if (state === "current" || state === "off") void runCheck();
    else if (state === "unreachable") void query.refetch();
  };

  const running = runningVersion(response);
  const failed = response ? failedUpdate(response) : null;
  const label: Record<ButtonState, string> = {
    loading: t("checkForUpdates"),
    unreachable: t("unreachable"),
    installing: restarting
      ? t("restarting")
      : t("installing", { version: pending?.version ?? status?.installing?.version ?? "" }),
    checking: t("checking"),
    off: t("off"),
    failed: t("failed", { version: failed?.version ?? "" }),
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
          {response && status ? (
            <UpdatePanel
              state={shown}
              response={response}
              status={status}
              pending={pending}
              restarting={restarting}
              slow={outcome === "slow"}
              checking={checking}
              now={now}
              onInstall={(update, anyway) => {
                setOpen(false);
                setConfirm({ update, anyway });
              }}
              onCheck={() => void runCheck()}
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
