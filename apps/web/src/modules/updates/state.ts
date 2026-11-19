import type { Update, UpdaterStatus, UpdatesResponse } from "@crm/shared/api/updates";

/**
 * The update button's logic, free of React: which state a status shows, and
 * how an installation is followed until the updater reports its result
 * (docs: https://github.com/meldgrove/updater#the-apps-update-button).
 */

export type ButtonState =
  | "loading"
  | "unreachable"
  | "installing"
  | "checking"
  | "off"
  | "failed"
  | "available"
  | "attention"
  | "current";

/**
 * An installation this tab follows: one an administrator started here
 * (remembered before the request), or one a status reported. Kept in
 * sessionStorage across reloads.
 */
export type PendingInstall = {
  version: string;
  /** The CRM's version when this tab began to follow it. */
  from: string | null;
  /** Epoch milliseconds (this browser's clock): when this tab began to follow it. */
  startedAt: number;
  /** The updater accepted it (202) or a status reported it; until then the request's answer was unclear. */
  confirmed: boolean;
  /** `installing.startedAt` (the updater's clock), once a status reported the installation. */
  installStartedAt: string | null;
  /** Epoch milliseconds of an unclear answer to the install request. */
  answeredAt: number | null;
  /** Why the answer to the install request was unclear. */
  reason: string | null;
  /** The CRM or its update service did not answer at least once since (it restarted). */
  outage: boolean;
};

type Installing = NonNullable<UpdaterStatus["installing"]>;
type LastResult = NonNullable<UpdaterStatus["last"]>;

export const SLOW_AFTER_MS = 15 * 60_000;
/** How long an unclear install request is reconciled with the status before it counts as not started. */
export const RECONCILE_MS = 60_000;
const FAILED_RESULTS = new Set(["failed", "rolled-back"]);

/** A failure the popover shows: its version, why, and the offer to try again (null: no longer offered). */
export type Failure = { version: string; message: string | null; offer: Update | null };

/**
 * The failure to show: that of an installation this tab followed (`recent`,
 * while it is still the updater's latest result), else the latest result
 * when it failed and the update is marked failed.
 */
export function failureOf(
  response: UpdatesResponse | undefined,
  recent: LastResult | null = null,
): Failure | null {
  const status = response?.updater;
  const last = status?.last;
  if (!status || !last || !FAILED_RESULTS.has(last.result)) return null;
  if (recent && recent.version === last.version && recent.finishedAt === last.finishedAt) {
    const offer = [status.available, status.attention].find((update) => update?.version === last.version);
    return { version: last.version, message: last.message ?? offer?.failed ?? null, offer: offer ?? null };
  }
  if (status.available?.failed) {
    return { version: status.available.version, message: status.available.failed, offer: status.available };
  }
  if (status.attention && status.attention.version === last.version) {
    return {
      version: last.version,
      message: status.attention.failed ?? last.message,
      offer: status.attention,
    };
  }
  return null;
}

/** What the popover shows: the button's state, but a running check does not hide the result before it. */
export function panelState(
  response: UpdatesResponse | undefined,
  pending: PendingInstall | null,
  recent: LastResult | null = null,
): Exclude<ButtonState, "checking"> {
  if (pending) return "installing";
  if (!response) return "loading";
  const status = response.updater;
  if (!response.reachable || !status) return "unreachable";
  if (status.installing) return "installing";
  if (failureOf(response, recent)) return "failed";
  if (status.available) return "available";
  if (status.attention) return "attention";
  // Mode off still shows what is new (without installing); "off" only when nothing is.
  return status.mode === "off" ? "off" : "current";
}

/** The state of the button: the first that applies. */
export function buttonState(
  response: UpdatesResponse | undefined,
  options: { checking: boolean; pending: PendingInstall | null; recent?: LastResult | null },
): ButtonState {
  const shown = panelState(response, options.pending, options.recent ?? null);
  if (shown === "loading" || shown === "unreachable" || shown === "installing") return shown;
  return options.checking || response?.updater?.checking ? "checking" : shown;
}

/**
 * Whether a click opens the popover (else it checks): there is something to
 * show. A followed installation always has one, for its progress and the
 * warning after 15 minutes, also while the CRM or its update service restarts.
 */
export function hasPanel(
  state: ButtonState,
  response: UpdatesResponse | undefined,
  pending: PendingInstall | null = null,
): boolean {
  if (pending) return true;
  if (!response?.updater) return false;
  return state === "available" || state === "attention" || state === "failed" || state === "installing";
}

/** Whether an Update can be installed from the popover: not in mode off, and an attention offer only while the channel is not locked. */
export function canInstall(status: UpdaterStatus, update: Update): boolean {
  if (status.mode === "off") return false;
  return update !== status.attention || status.channelLocked === null;
}

/** An attempt to install `version`, remembered before the request; unconfirmed until the updater accepts it. */
export function startAttempt(
  version: string,
  before: UpdatesResponse | undefined,
  now: number,
): PendingInstall {
  return {
    version,
    from: before?.app.version ?? null,
    startedAt: now,
    confirmed: false,
    installStartedAt: null,
    answeredAt: null,
    reason: null,
    outage: false,
  };
}

/** Follows an installation that a status reports (another administrator's, an automatic one, or a retry). */
export function adoptInstall(installing: Installing, response: UpdatesResponse, now: number): PendingInstall {
  return {
    ...startAttempt(installing.version, response, now),
    confirmed: true,
    installStartedAt: installing.startedAt,
  };
}

/** Identifies a reported installation, to leave one alone after "Stop waiting". */
export function installKey(installing: Installing): string {
  return `${installing.version} ${installing.startedAt}`;
}

/**
 * The result of the followed installation in `last`: its version, finished
 * at or after this tab began to follow it, or after the updater started it.
 */
function freshLast(pending: PendingInstall, status: UpdaterStatus | null): LastResult | null {
  const last = status?.last;
  if (!last || last.version !== pending.version) return null;
  const finished = Date.parse(last.finishedAt);
  if (finished >= pending.startedAt) return last;
  return pending.installStartedAt !== null && finished >= Date.parse(pending.installStartedAt) ? last : null;
}

/**
 * Takes a fresh status into the followed installation: confirms an attempt
 * the status reports (running or finished), and adopts a reported
 * installation when this tab follows none, or in place of an unconfirmed
 * attempt (another administrator or an automatic install was faster).
 * `ignore`: the `installKey` of an installation this tab stopped waiting for.
 */
export function followStatus(
  pending: PendingInstall | null,
  response: UpdatesResponse,
  now: number,
  ignore: string | null = null,
): PendingInstall | null {
  const status = response.updater;
  const installing = status?.installing ?? null;
  const adoptable = installing !== null && installKey(installing) !== ignore;
  if (!pending) return adoptable ? adoptInstall(installing, response, now) : null;
  if (installing && installing.version === pending.version) {
    if (pending.confirmed && pending.installStartedAt === installing.startedAt) return pending;
    return { ...pending, confirmed: true, installStartedAt: installing.startedAt };
  }
  if (pending.confirmed) return pending;
  if (adoptable) return adoptInstall(installing, response, now);
  return freshLast(pending, status) ? { ...pending, confirmed: true } : pending;
}

/** An answer to the install request: 202; a refusal (409 or another 4xx); or unclear (200 without updater, network error, timeout, 5xx). */
export type InstallAnswer =
  | { kind: "accepted"; response: UpdatesResponse }
  | { kind: "refused"; error: string; response: UpdatesResponse | null }
  | { kind: "unclear"; error: string | null };

/**
 * What an answer to the install request does with the attempt: accepted
 * confirms it; a refusal forgets it (and returns the error), unless its status
 * reports a running installation, which is followed instead; an unclear answer
 * keeps it, to reconcile with the status for `RECONCILE_MS`.
 */
export function answerInstall(
  attempt: PendingInstall,
  answer: InstallAnswer,
  now: number,
): { pending: PendingInstall | null; error: string | null } {
  if (answer.kind === "accepted") {
    return { pending: { ...followStatus(attempt, answer.response, now)!, confirmed: true }, error: null };
  }
  if (answer.kind === "unclear") {
    return { pending: { ...attempt, answeredAt: now, reason: answer.error }, error: null };
  }
  const installing = answer.response?.updater?.installing;
  if (!answer.response || !installing) return { pending: null, error: answer.error };
  return { pending: followStatus({ ...attempt, confirmed: false }, answer.response, now), error: null };
}

export type InstallOutcome = "done" | "failed" | "waiting" | "slow" | "not-started";

/**
 * Where the followed installation stands after `response`, a status answer
 * received after it started (undefined: none, or the CRM did not answer).
 * The first that applies:
 * 1. `last` reports it failed or rolled back: failed.
 * 2. The updater still installs it: waiting, also when the CRM already runs
 *    the version (on a server it may still roll back).
 * 3. `last` reports it installed: done.
 * 4. `last` reports the platform accepted it: done once the CRM runs the
 *    version, or, where the CRM's version cannot tell (none, or a digest),
 *    once it changed or the CRM answered again after an outage.
 * 5. Nothing reports it any more and the CRM runs the version: done.
 * An unconfirmed attempt that no status reported within `RECONCILE_MS` of its
 * unclear answer did not start; any other turns slow after 15 minutes.
 */
export function installOutcome(
  pending: PendingInstall,
  response: UpdatesResponse | undefined,
  now: number,
): InstallOutcome {
  const status = response?.updater ?? null;
  const last = freshLast(pending, status);
  if (response && status) {
    const version = response.app.version;
    if (last && FAILED_RESULTS.has(last.result)) return "failed";
    if (status.installing?.version !== pending.version) {
      if (last?.result === "installed") return "done";
      if (last?.result === "accepted") {
        if (version === pending.version) return "done";
        const comparable = version !== null && !pending.version.startsWith("sha256:");
        const changed = version !== null && pending.from !== null && version !== pending.from;
        if (!comparable && (pending.outage || changed)) return "done";
      } else if (version === pending.version) return "done";
    }
  }
  if (
    response &&
    !pending.confirmed &&
    !last &&
    status?.installing?.version !== pending.version &&
    now - (pending.answeredAt ?? pending.startedAt) > RECONCILE_MS
  ) {
    return "not-started";
  }
  return now - pending.startedAt > SLOW_AFTER_MS ? "slow" : "waiting";
}

const STORAGE_KEY = "crm.updates.install";

export function loadPending(): PendingInstall | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as Partial<PendingInstall> | null;
    if (!value || typeof value.version !== "string" || typeof value.startedAt !== "number") return null;
    return { ...startAttempt(value.version, undefined, value.startedAt), ...value } as PendingInstall;
  } catch {
    return null;
  }
}

export function savePending(pending: PendingInstall | null) {
  try {
    if (pending) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage, a reload during the restart stops waiting; nothing else breaks.
  }
}

/** "3d", "12h", "30m", "45s" or seconds ("3600") as a count and unit; null for none or unknown. */
export function cooldownParts(
  cooldown: string | null,
): { unit: "days" | "hours" | "minutes" | "seconds"; count: number } | null {
  const match = cooldown?.trim().match(/^(\d+)\s*([dhms]?)$/);
  if (!match) return null;
  const count = Number(match[1]);
  if (count === 0) return null;
  if (match[2] === "d") return { unit: "days", count };
  if (match[2] === "h") return { unit: "hours", count };
  if (match[2] === "m") return { unit: "minutes", count };
  if (match[2] === "s" || count % 60 !== 0) return { unit: "seconds", count };
  if (count % 86_400 === 0) return { unit: "days", count: count / 86_400 };
  if (count % 3600 === 0) return { unit: "hours", count: count / 3600 };
  return { unit: "minutes", count: count / 60 };
}

/** "02:00-05:00" as its start and end. */
export function windowParts(window: string | null): { start: string; end: string } | null {
  const match = window?.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
  return match ? { start: match[1]!, end: match[2]! } : null;
}

/** How many notes the popover lists, and how many changes it leaves out. */
export const MAX_NOTES = 8;
export function noteSummary(update: Update): { notes: string[]; more: number } {
  const notes = update.notes.slice(0, MAX_NOTES);
  return { notes, more: Math.max(update.changes, update.notes.length) - notes.length };
}
