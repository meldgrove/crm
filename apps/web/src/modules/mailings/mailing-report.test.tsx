import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Mailing } from "@crm/shared/api/mailings";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { MailingReport } from "./mailing-report";

const ID = "00000000-0000-4000-8000-0000000000e1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mailing(overrides: Partial<Mailing>): Mailing {
  return {
    id: ID,
    name: "Spring news",
    subject: "Spring",
    bodyHtml: "<p>Hello</p>",
    status: "scheduled",
    audience: null,
    audienceLabel: null,
    template: null,
    account: null,
    trackOpens: false,
    trackClicks: false,
    scheduledAt: "2026-11-01T10:00:00.000Z",
    startedAt: null,
    completedAt: null,
    counts: {
      recipients: 0,
      pending: 0,
      sending: 0,
      sent: 0,
      failed: 0,
      suppressed: 0,
      bounced: 0,
      unknown: 0,
      cancelled: 0,
      opened: 0,
      clicked: 0,
    },
    lastError: null,
    owner: null,
    team: null,
    sentBy: { id: ID, label: "Robin Example" },
    access: "manage",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

const none = { items: [], total: 0, page: 1, pageSize: 50 };
const routes = {
  [`GET /mailings/${ID}/recipients`]: () => none,
  [`POST /mailings/${ID}/back-to-draft`]: () => mailing({ status: "draft" }),
};

describe("MailingReport", () => {
  it("says why a due mailing still waits", async () => {
    stubApi(routes);
    renderWithApp(<MailingReport mailing={mailing({ lastError: "Not started yet: reason" })} search={{}} />, {
      role: "manager",
    });
    expect(await screen.findByText("Not started yet: reason")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel schedule" })).toBeInTheDocument();
  });

  it("offers to change and send again only for a mailing that never started", async () => {
    const calls = stubApi(routes);
    const failed = mailing({ status: "failed", lastError: "No sender" });
    const view = renderWithApp(<MailingReport mailing={failed} search={{}} />, {
      role: "manager",
    });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Change and send again" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([
        `/mailings/${ID}/back-to-draft`,
      ]),
    );
    view.unmount();
    renderWithApp(
      <MailingReport mailing={{ ...failed, startedAt: "2026-11-01T10:00:00.000Z" }} search={{}} />,
      { role: "manager" },
    );
    expect(await screen.findByText("No sender")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change and send again" })).not.toBeInTheDocument();
  });
});
