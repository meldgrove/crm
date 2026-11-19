import { describe, expect, it } from "vitest";
import type { Update, UpdatesResponse, UpdaterStatus } from "@crm/shared/api/updates";
import {
  SLOW_AFTER_MS,
  buttonState,
  cooldownParts,
  hasPanel,
  panelState,
  installOutcome,
  noteSummary,
  pendingInstall,
  windowParts,
  type PendingInstall,
} from "./state";

const release = (version: string, extra: Partial<Update> = {}): Update => ({
  version,
  preview: false,
  publishedAt: "2026-11-18T08:00:00.000Z",
  url: null,
  notes: [],
  changes: 0,
  installsAt: null,
  failed: null,
  ...extra,
});

function status(extra: Partial<UpdaterStatus> = {}): UpdaterStatus {
  return {
    updater: "0.2.0",
    mode: "host",
    channel: "stable",
    channelLocked: null,
    installed: "0.2.0",
    available: null,
    attention: null,
    installing: null,
    last: null,
    checking: false,
    checkedAt: null,
    error: null,
    automatic: true,
    cooldown: "3d",
    window: null,
    timezone: "UTC",
    ...extra,
  };
}

function response(updater: UpdaterStatus | null, version: string | null = "0.2.0"): UpdatesResponse {
  return { app: { version }, reachable: updater !== null, updater, error: null };
}

const idle = { checking: false, pending: null };

describe("buttonState", () => {
  it("derives every state of the table from a status", () => {
    expect(buttonState(undefined, idle)).toBe("loading");
    expect(buttonState(response(null), idle)).toBe("unreachable");
    expect(buttonState(response(status()), idle)).toBe("current");
    expect(buttonState(response(status({ checking: true })), idle)).toBe("checking");
    expect(buttonState(response(status()), { ...idle, checking: true })).toBe("checking");
    expect(buttonState(response(status({ available: release("0.2.1") })), idle)).toBe("available");
    expect(buttonState(response(status({ attention: release("0.3.0") })), idle)).toBe("attention");
    expect(
      buttonState(response(status({ available: release("0.2.1"), attention: release("0.3.0") })), idle),
    ).toBe("available");
    expect(
      buttonState(
        response(
          status({
            installing: {
              version: "0.2.1",
              startedAt: "2026-11-19T08:00:00Z",
              manual: false,
              stage: "pulling",
            },
          }),
        ),
        idle,
      ),
    ).toBe("installing");
    // Mode off still shows what is new; "off" only when nothing is.
    expect(buttonState(response(status({ mode: "off", available: release("0.2.1") })), idle)).toBe(
      "available",
    );
    expect(buttonState(response(status({ mode: "off", attention: release("0.3.0") })), idle)).toBe(
      "attention",
    );
    expect(buttonState(response(status({ mode: "off" })), idle)).toBe("off");
  });

  it("shows a failure only while the latest result failed and the update is marked", () => {
    const last = { version: "0.2.1", message: "unhealthy", finishedAt: "2026-11-19T08:00:00Z" };
    const failed = status({
      available: release("0.2.1", { failed: "unhealthy" }),
      last: { ...last, result: "rolled-back" },
    });
    expect(buttonState(response(failed), idle)).toBe("failed");
    expect(buttonState(response({ ...failed, last: { ...last, result: "failed" } }), idle)).toBe("failed");
    // A newer release after the failure: available again.
    expect(buttonState(response({ ...failed, available: release("0.2.2") }), idle)).toBe("available");
    // An "install anyway" of a release with upgrade steps that failed.
    expect(
      buttonState(
        response(
          status({ attention: release("0.3.0"), last: { ...last, version: "0.3.0", result: "failed" } }),
        ),
        idle,
      ),
    ).toBe("failed");
  });

  it("keeps the popover's content during a check, and opens it only with something to show", () => {
    const available = response(status({ available: release("0.2.1"), checking: true }));
    expect(buttonState(available, idle)).toBe("checking");
    expect(panelState(available, null)).toBe("available");
    expect(hasPanel("available", available)).toBe(true);
    expect(hasPanel("current", response(status()))).toBe(false);
    expect(hasPanel("off", response(status({ mode: "off" })))).toBe(false);
    expect(hasPanel("installing", undefined)).toBe(false);
  });

  it("keeps installing while this tab waits, even when the CRM does not answer", () => {
    const pending = pendingInstall("0.2.1", response(status()), 0);
    expect(buttonState(undefined, { checking: false, pending })).toBe("installing");
    expect(buttonState(response(null), { checking: false, pending })).toBe("installing");
  });
});

describe("installOutcome", () => {
  const before = response(status({ available: release("0.2.1") }));
  const pending: PendingInstall = pendingInstall("0.2.1", before, 1_000);
  const after = (last: UpdaterStatus["last"], version: string | null = "0.2.0") =>
    response(status({ last }), version);
  const finishedAt = "2026-11-19T08:05:00Z";

  it("is done when the CRM runs the new version", () => {
    expect(installOutcome(pending, response(status(), "0.2.1"), 2_000)).toBe("done");
  });

  it("waits for the new CRM after the updater reports success", () => {
    const installed = after({ version: "0.2.1", result: "installed", message: null, finishedAt });
    expect(installOutcome(pending, installed, 2_000)).toBe("waiting");
    expect(installOutcome({ ...pending, outage: true }, installed, 2_000)).toBe("done");
    // An image without a version, named by its digest: the CRM's version changed.
    const digest = pendingInstall("sha256:0123456789ab", before, 1_000);
    const accepted = (version: string) =>
      after({ version: "sha256:0123456789ab", result: "accepted", message: null, finishedAt }, version);
    expect(installOutcome(digest, accepted("0.2.0"), 2_000)).toBe("waiting");
    expect(installOutcome(digest, accepted("0.2.1"), 2_000)).toBe("done");
    // Development: no version to compare.
    const development = pendingInstall("0.2.1", response(status(), null), 1_000);
    expect(installOutcome(development, after(installed.updater!.last, null), 2_000)).toBe("done");
  });

  it("fails on a new failed or rolled-back result for the version, not on an earlier one", () => {
    const rolledBack = { version: "0.2.1", result: "rolled-back" as const, message: "unhealthy", finishedAt };
    expect(installOutcome(pending, after(rolledBack), 2_000)).toBe("failed");
    expect(installOutcome(pending, after({ ...rolledBack, result: "failed" }), 2_000)).toBe("failed");
    const retry = pendingInstall("0.2.1", after(rolledBack), 3_000);
    expect(installOutcome(retry, after(rolledBack), 4_000)).toBe("waiting");
    expect(installOutcome(pending, after({ ...rolledBack, version: "0.2.0" }), 2_000)).toBe("waiting");
  });

  it("turns slow after 15 minutes without a result", () => {
    expect(installOutcome(pending, before, 1_000 + SLOW_AFTER_MS)).toBe("waiting");
    expect(installOutcome(pending, undefined, 1_001 + SLOW_AFTER_MS)).toBe("slow");
  });
});

describe("helpers", () => {
  it("reads cooldowns", () => {
    expect(cooldownParts("3d")).toEqual({ unit: "days", count: 3 });
    expect(cooldownParts("12h")).toEqual({ unit: "hours", count: 12 });
    expect(cooldownParts("30m")).toEqual({ unit: "minutes", count: 30 });
    expect(cooldownParts("259200")).toEqual({ unit: "days", count: 3 });
    expect(cooldownParts("5400")).toEqual({ unit: "minutes", count: 90 });
    expect(cooldownParts("45")).toEqual({ unit: "seconds", count: 45 });
    expect(cooldownParts("0")).toBeNull();
    expect(cooldownParts(null)).toBeNull();
    expect(cooldownParts("soon")).toBeNull();
  });

  it("reads install windows", () => {
    expect(windowParts("02:00-05:00")).toEqual({ start: "02:00", end: "05:00" });
    expect(windowParts(null)).toBeNull();
  });

  it("lists up to 8 notes and counts the rest", () => {
    const notes = Array.from({ length: 15 }, (_, index) => `Change ${index + 1}`);
    expect(noteSummary(release("0.2.1", { notes, changes: 40 }))).toEqual({
      notes: notes.slice(0, 8),
      more: 32,
    });
    expect(noteSummary(release("0.2.1", { notes: ["One"], changes: 1 }))).toEqual({
      notes: ["One"],
      more: 0,
    });
  });
});
