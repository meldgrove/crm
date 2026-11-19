import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { Me } from "@crm/shared/api/me";
import type { UpdatesResponse, UpdaterStatus } from "@crm/shared/api/updates";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LocaleContext } from "@/i18n";
import { mockApi, testMe } from "@/modules/activities/test-helpers";
import { UpdateButton } from "./update-button";
import { UpdatesSection } from "./updates-section";

const STATUS: UpdaterStatus = {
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
  checkedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  error: null,
  automatic: true,
  cooldown: "3d",
  window: "02:00-05:00",
  timezone: "UTC",
};

const AVAILABLE = {
  version: "0.2.1",
  preview: false,
  publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  url: "https://github.com/meldgrove/crm/releases/tag/v0.2.1",
  notes: Array.from({ length: 10 }, (_, index) => `Change ${index + 1}`),
  changes: 12,
  installsAt: new Date(Date.now() + 86_400_000).toISOString(),
  failed: null,
};

const reply = (updater: UpdaterStatus | null, version: string | null = "0.2.0"): UpdatesResponse => ({
  app: { version },
  reachable: updater !== null,
  updater,
  error: updater ? null : "The update service is not reachable.",
});

function renderAs(role: "admin" | "manager", ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(["me"], { ...testMe, user: { ...testMe.user, role } } as Me);
  const rootRoute = createRootRoute({ component: () => <>{ui}</> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <LocaleContext.Provider value="en">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </LocaleContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("UpdateButton", () => {
  it("is not there for people who are not administrators", async () => {
    const calls = mockApi({ "GET /updates": () => reply(STATUS) });
    renderAs("manager", <UpdateButton />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("checks on click when up to date", async () => {
    const calls = mockApi({
      "GET /updates": () => reply(STATUS),
      "POST /updates/check": () => reply({ ...STATUS, available: AVAILABLE }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Up to date · 0.2.0" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    // The check found an update: the popover shows it.
    expect(await screen.findByRole("heading", { name: "Update available" })).toBeInTheDocument();
  });

  it("shows an available update and installs it after confirmation", async () => {
    let installed = false;
    const calls = mockApi({
      "GET /updates": () =>
        installed
          ? reply({
              ...STATUS,
              installing: {
                version: "0.2.1",
                startedAt: new Date().toISOString(),
                manual: true,
                stage: "pulling",
              },
            })
          : reply({ ...STATUS, available: AVAILABLE }),
      "POST /updates/install": () => {
        installed = true;
        return new Response(
          JSON.stringify(
            reply({
              ...STATUS,
              available: AVAILABLE,
              installing: {
                version: "0.2.1",
                startedAt: new Date().toISOString(),
                manual: true,
                stage: "requested",
              },
            }),
          ),
          { status: 202 },
        );
      },
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);

    await user.click(await screen.findByRole("button", { name: "Update available · 0.2.1" }));
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByText("0.2.1")).toBeInTheDocument();
    expect(within(popover).getByText("· 2 days ago")).toBeInTheDocument();
    expect(within(popover).getAllByRole("listitem")).toHaveLength(9);
    expect(within(popover).getByText("and 4 more changes")).toBeInTheDocument();
    expect(within(popover).getByRole("link", { name: /Release notes/ })).toHaveAttribute(
      "href",
      AVAILABLE.url,
    );
    expect(within(popover).getByText(/^Installs automatically on /)).toBeInTheDocument();
    expect(within(popover).getByText("Installed: 0.2.0 · Stable")).toBeInTheDocument();
    expect(within(popover).getByText("Checked 5 minutes ago")).toBeInTheDocument();

    await user.click(within(popover).getByRole("button", { name: "Install now" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Install 0.2.1 now?" });
    expect(
      within(confirm).getByText(
        "Meldgrove CRM restarts and is unavailable for a moment. Database changes run automatically.",
      ),
    ).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Install" }));

    await waitFor(() =>
      expect(calls.find((call) => call.method === "POST")?.body).toEqual({ version: "0.2.1" }),
    );
    expect(await screen.findByRole("button", { name: "Installing 0.2.1…" })).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem("crm.updates.install")!)).toMatchObject({
      version: "0.2.1",
      from: "0.2.0",
    });
    expect(
      await screen.findByText("Meldgrove CRM restarts. This page reloads when it is back."),
    ).toBeInTheDocument();
  });

  it("shows why an update failed and why the updater refused", async () => {
    mockApi({
      "GET /updates": () =>
        reply({
          ...STATUS,
          available: { ...AVAILABLE, installsAt: null, failed: 'service "migrate" exited with 1' },
          last: {
            version: "0.2.1",
            result: "rolled-back",
            message: "migrate failed. 0.2.0 runs again.",
            finishedAt: new Date().toISOString(),
          },
        }),
      "POST /updates/install": () =>
        new Response(JSON.stringify({ ...reply(STATUS), error: "0.2.1 is not offered; check again." }), {
          status: 409,
        }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Update to 0.2.1 failed" }));
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByText('service "migrate" exited with 1')).toBeInTheDocument();
    expect(within(popover).getByText("0.2.0 is still running.")).toBeInTheDocument();
    await user.click(within(popover).getByRole("button", { name: "Try again" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Install" }));
    // The refusal brings the latest status: up to date.
    expect(await screen.findByRole("button", { name: "Up to date · 0.2.0" })).toBeInTheDocument();
    expect(sessionStorage.getItem("crm.updates.install")).toBeNull();
  });

  it("names the states without a popover", async () => {
    let next = reply(null);
    mockApi({ "GET /updates": () => next });
    const view = renderAs("admin", <UpdateButton />);
    expect(
      await screen.findByRole("button", { name: "No update service. See the deployment guide." }),
    ).toBeInTheDocument();
    view.unmount();
    next = reply({ ...STATUS, mode: "off", automatic: false });
    renderAs("admin", <UpdateButton />);
    expect(
      await screen.findByRole("button", { name: "Automatic updates are off on this server" }),
    ).toBeInTheDocument();
  });

  it("shows an update while updates are off, without installing it", async () => {
    mockApi({
      "GET /updates": () =>
        reply({ ...STATUS, mode: "off", automatic: false, available: { ...AVAILABLE, installsAt: null } }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Update available · 0.2.1" }));
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByText("Change 1")).toBeInTheDocument();
    expect(within(popover).getByRole("link", { name: /Release notes/ })).toBeInTheDocument();
    expect(within(popover).queryByRole("button", { name: "Install now" })).not.toBeInTheDocument();
    expect(popover).toHaveTextContent(
      "Automatic updates are off on this server, so it cannot install from here. See the deployment guide.",
    );
    expect(within(popover).getByRole("link", { name: "deployment guide" })).toHaveAttribute(
      "href",
      expect.stringContaining("docs/deployment.md"),
    );
  });
});

describe("UpdatesSection", () => {
  it("shows the version and channel, and saves another channel", async () => {
    const calls = mockApi({
      "GET /updates": () => reply(STATUS),
      "POST /updates/channel": () =>
        reply({
          ...STATUS,
          channel: "preview",
          cooldown: null,
          available: { ...AVAILABLE, version: "0.2.1-preview.3", preview: true },
        }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdatesSection />);
    expect(await screen.findByText("0.2.0")).toBeInTheDocument();
    expect(
      screen.getByText("On: releases install automatically after 3 days, between 02:00 and 05:00 (UTC)."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Releases. Updates that need no action install automatically after 3 days."),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Stable (recommended)" })).toBeChecked();
    const save = screen.getByRole("button", { name: "Save channel" });
    expect(save).toBeDisabled();

    await user.click(screen.getByRole("radio", { name: "Preview" }));
    await user.click(save);
    await waitFor(() =>
      expect(calls.find((call) => call.method === "POST")?.body).toEqual({ channel: "preview" }),
    );
    expect(await screen.findByText("Update available · 0.2.1-preview.3")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Preview" })).toBeChecked();
  });

  it("disables the channel when it is locked or the updater is unreachable", async () => {
    let next = reply({ ...STATUS, mode: "platform", channelLocked: "The platform's image tag decides." });
    mockApi({ "GET /updates": () => next });
    const view = renderAs("admin", <UpdatesSection />);
    expect(await screen.findByText("The platform's image tag decides.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Preview" })).toBeDisabled();
    expect(screen.getByText("The platform installs them (deploy link).")).toBeInTheDocument();
    view.unmount();

    next = reply(null, null);
    renderAs("admin", <UpdatesSection />);
    expect(await screen.findByText("development")).toBeInTheDocument();
    expect(
      screen.getByText(/The update service is not reachable. Automatic updates need/),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Stable (recommended)" })).toBeDisabled();
  });
});
