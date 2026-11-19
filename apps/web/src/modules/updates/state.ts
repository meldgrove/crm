import type { Update, UpdatesResponse } from "@crm/shared/api/updates";

/**
 * The update button's logic, free of React (Meldgrove docs/updates.md,
 * "Button"): which state a status shows, and when an installation that an
 * administrator started here is done.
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

/** An installation started in this tab; kept in sessionStorage across reloads. */
export type PendingInstall = {
  version: string;
  /** The CRM's version when it started. */
  from: string | null;
  /** Epoch milliseconds. */
  startedAt: number;
  /** `finishedAt` of the updater's `last` when it started, to tell a new result from an old one. */
  lastBefore: string | null;
  /** The CRM did not answer at least once since (it restarted). */
  outage: boolean;
};

export const SLOW_AFTER_MS = 15 * 60_000;
const FAILED_RESULTS = new Set(["failed", "rolled-back"]);

/** The update whose last installation failed, when that is the latest result. */
export function failedUpdate(response: UpdatesResponse): Update | null {
  const status = response.updater;
  if (!status?.last || !FAILED_RESULTS.has(status.last.result)) return null;
  if (status.available?.failed) return status.available;
  if (status.attention && status.attention.version === status.last.version) return status.attention;
  return null;
}

/** What the popover shows: the button's state, but a running check does not hide the result before it. */
export function panelState(
  response: UpdatesResponse | undefined,
  pending: PendingInstall | null,
): Exclude<ButtonState, "checking"> {
  if (pending) return "installing";
  if (!response) return "loading";
  const status = response.updater;
  if (!response.reachable || !status) return "unreachable";
  if (status.installing) return "installing";
  if (status.mode === "off") return "off";
  if (failedUpdate(response)) return "failed";
  if (status.available) return "available";
  if (status.attention) return "attention";
  return "current";
}

/** The state of the button: the first that applies, in the order of the table in docs/updates.md. */
export function buttonState(
  response: UpdatesResponse | undefined,
  options: { checking: boolean; pending: PendingInstall | null },
): ButtonState {
  const shown = panelState(response, options.pending);
  if (shown === "loading" || shown === "unreachable" || shown === "installing") return shown;
  return options.checking || response?.updater?.checking ? "checking" : shown;
}

/** Whether a click opens the popover (else it checks): there is something to show. */
export function hasPanel(state: ButtonState, response: UpdatesResponse | undefined): boolean {
  const status = response?.updater;
  if (!status) return false;
  if (state === "off") return Boolean(status.available ?? status.attention);
  return state === "available" || state === "attention" || state === "failed" || state === "installing";
}

export type InstallOutcome = "done" | "failed" | "waiting" | "slow";

/**
 * Done when the CRM runs the version, or when the updater reports it
 * installed (or the platform accepted it) and the CRM changed or came back
 * after an outage. A CRM without a version (development, images built from
 * source) cannot change it, so the updater's report suffices there.
 */
export function installOutcome(
  pending: PendingInstall,
  response: UpdatesResponse | undefined,
  now: number,
): InstallOutcome {
  if (response) {
    const version = response.app.version;
    if (version === pending.version) return "done";
    const last = response.updater?.last;
    if (last && last.version === pending.version && last.finishedAt !== pending.lastBefore) {
      if (FAILED_RESULTS.has(last.result)) return "failed";
      if (version !== pending.from || pending.outage || version === null) return "done";
    }
  }
  return now - pending.startedAt > SLOW_AFTER_MS ? "slow" : "waiting";
}

/** The pending installation of `version`, from the status before it was requested. */
export function pendingInstall(version: string, before: UpdatesResponse, now: number): PendingInstall {
  return {
    version,
    from: before.app.version,
    startedAt: now,
    lastBefore: before.updater?.last?.finishedAt ?? null,
    outage: false,
  };
}

const STORAGE_KEY = "crm.updates.install";

export function loadPending(): PendingInstall | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as PendingInstall | null;
    return value && typeof value.version === "string" && typeof value.startedAt === "number" ? value : null;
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
