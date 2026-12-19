import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import type { SystemStatus } from "@crm/shared/api/status";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { StatusPage } from "./status-page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function status(worker: Partial<SystemStatus["worker"]>): SystemStatus {
  return {
    checkedAt: "2026-05-01T10:00:00.000Z",
    version: null,
    database: { ok: true, latencyMs: 1, migrations: 2 },
    backup: null,
    worker: {
      stalled: false,
      ok: true,
      queues: [],
      totals: { pending: 0, running: 0, failed: 0 },
      oldestPendingSeconds: null,
      recentFailures: [],
      schedules: [],
      ...worker,
    },
    email: {
      failedMailing: 0,
      pendingTransactional: 0,
      failedTransactional: 0,
      unclearTransactional: 0,
      failedInbound: 0,
    },
    webhooks: { failedDeliveries: 0, pendingDeliveries: 0 },
    configuration: {
      appUrl: "https://crm.example.org",
      publicUrl: "https://crm.example.org",
      appRole: "all",
      singleSignOn: false,
      singleSignOnName: null,
      passwordLogin: true,
      smtpFallback: false,
      mailFrom: false,
      trustProxy: false,
      auditRetentionDays: null,
    },
  } as SystemStatus;
}

describe("StatusPage", () => {
  it("shows the version of a release image", async () => {
    stubApi({ "GET /status": () => ({ ...status({}), version: "1.4.0" }) });
    renderWithApp(<StatusPage />, { role: "admin" });
    expect((await screen.findByText("Version")).nextElementSibling).toHaveTextContent("1.4.0");
  });

  it("says when an image built from source has no version", async () => {
    stubApi({ "GET /status": () => status({}) });
    renderWithApp(<StatusPage />, { role: "admin" });
    expect((await screen.findByText("Version")).nextElementSibling).toHaveTextContent("Not set");
  });

  it("says nothing is waiting when the queue is empty", async () => {
    stubApi({ "GET /status": () => status({}) });
    renderWithApp(<StatusPage />, { role: "admin" });
    expect(await screen.findByText("No job is waiting.")).toBeInTheDocument();
  });

  it("explains waiting jobs that are only due later, such as retries", async () => {
    stubApi({
      "GET /status": () =>
        status({
          queues: [{ task: "webhook.deliver", pending: 3, running: 0, failed: 0 }],
          totals: { pending: 3, running: 0, failed: 0 },
          oldestPendingSeconds: null,
        }),
    });
    renderWithApp(<StatusPage />, { role: "admin" });
    expect(
      await screen.findByText(/No job is due now; the waiting ones are scheduled for later/),
    ).toBeInTheDocument();
    expect(screen.queryByText("No job is waiting.")).not.toBeInTheDocument();
  });
});
