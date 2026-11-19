import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { toast } from "sonner";
import type { Me } from "@crm/shared/api/me";
import type { UpdatesResponse, UpdaterStatus } from "@crm/shared/api/updates";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LocaleContext } from "@/i18n";
import { mockApi, testMe } from "@/modules/activities/test-helpers";
import { UpdateButton } from "./update-button";
import { UpdatesSection } from "./updates-section";
import { startAttempt } from "./state";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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

const KEY = "crm.updates.install";

/** The window loses and regains focus, and the network drops and returns: both refetch stale queries. */
function focusAndReconnect() {
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
}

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

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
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
      confirmed: true,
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

  it("remembers the installation before the request and keeps it when the answer is unclear", async () => {
    let answer: (response: Response) => void = () => undefined;
    mockApi({
      "GET /updates": () => reply({ ...STATUS, available: AVAILABLE }),
      "POST /updates/install": () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Update available · 0.2.1" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Install now" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Install" }));
    // Before any answer: a reload during the restart keeps following it.
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem("crm.updates.install")!)).toMatchObject({
        version: "0.2.1",
        confirmed: false,
      }),
    );
    answer(
      new Response(JSON.stringify({ error: { code: "internal_error", message: "Bad gateway" } }), {
        status: 502,
      }),
    );
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem("crm.updates.install")!)).toMatchObject({
        confirmed: false,
        reason: "Bad gateway",
      }),
    );
    expect(screen.getByRole("button", { name: "Installing 0.2.1…" })).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows the result of an installation it follows, also when the update is not marked failed", async () => {
    sessionStorage.setItem(
      "crm.updates.install",
      JSON.stringify({ ...startAttempt("0.2.1", reply(STATUS), Date.now() - 60_000), confirmed: true }),
    );
    mockApi({
      "GET /updates": () =>
        reply({
          ...STATUS,
          available: AVAILABLE,
          last: {
            version: "0.2.1",
            result: "rolled-back",
            message: "migrate failed. 0.2.0 runs again.",
            finishedAt: new Date().toISOString(),
          },
        }),
    });
    renderAs("admin", <UpdateButton />);
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByRole("heading", { name: "Update to 0.2.1 failed" })).toBeInTheDocument();
    expect(within(popover).getByText("migrate failed. 0.2.0 runs again.")).toBeInTheDocument();
    expect(within(popover).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(sessionStorage.getItem("crm.updates.install")).toBeNull();
  });

  it("keeps showing an installation while the CRM restarts, and stops waiting on request", async () => {
    const installStartedAt = new Date(Date.now() - 16 * 60_000).toISOString();
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        ...startAttempt("0.2.1", reply(STATUS), Date.now() - 16 * 60_000),
        confirmed: true,
        installStartedAt,
      }),
    );
    let back = false;
    mockApi({
      "GET /updates": () =>
        back
          ? reply({
              ...STATUS,
              installing: { version: "0.2.1", startedAt: installStartedAt, manual: true, stage: "starting" },
            })
          : new Response("", { status: 503 }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Restarting…" }));
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByRole("heading", { name: "Installing 0.2.1…" })).toBeInTheDocument();
    expect(within(popover).getByRole("alert")).toHaveTextContent(
      "This takes longer than expected. Check the server (journalctl -u meldgrove-updater-crm).",
    );
    await user.click(within(popover).getByRole("button", { name: "Stop waiting" }));
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The update service is back and still reports that installation: by the identity stored on
    // the attempt, the button leaves it alone (no fast polling) and promises no reload.
    back = true;
    focusAndReconnect();
    await user.click(await screen.findByRole("button", { name: "Installing 0.2.1…" }));
    const after = await screen.findByRole("dialog");
    expect(within(after).getByText("Starting")).toBeInTheDocument();
    expect(within(after).queryByText(/This page reloads/)).not.toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("ends an unconfirmed attempt 60 s after it started, also while every poll fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ ...startAttempt("0.2.1", reply(STATUS), Date.now()), reason: "Bad gateway" }),
    );
    const calls = mockApi({
      "GET /updates": () =>
        new Response(JSON.stringify({ error: { code: "internal_error", message: "Service unavailable" } }), {
          status: 503,
        }),
    });
    renderAs("admin", <UpdateButton />);
    expect(await screen.findByRole("button", { name: "Restarting…" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(50_000));
    expect(calls.length).toBeGreaterThan(10);
    expect(toast.error).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(toast.error).toHaveBeenCalledWith("The installation could not be confirmed", {
      description: "Service unavailable",
    });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("ends an unconfirmed attempt at its deadline also while the first status request waits offline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onlineManager.setOnline(false);
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        ...startAttempt("0.2.1", reply(STATUS), Date.now() - 55_000),
        lastError: "Bad gateway",
      }),
    );
    const calls = mockApi({ "GET /updates": () => reply(STATUS) });
    renderAs("admin", <UpdateButton />);
    expect(await screen.findByRole("button", { name: "Installing 0.2.1…" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(calls.filter((call) => call.url.pathname === "/api/v1/updates")).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledWith("The installation could not be confirmed", {
      description: "Bad gateway",
    });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("asks the update service once on a page loaded after the deadline before it ends the attempt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Polling stopped at a sign-in; the administrator signed in again 5 minutes later.
    const startedAt = Date.now() - 5 * 60_000;
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        ...startAttempt("0.2.1", reply(STATUS), startedAt),
        lastError: "Sign in again to continue.",
      }),
    );
    const installed = reply(
      {
        ...STATUS,
        installed: "0.2.1",
        last: {
          version: "0.2.1",
          result: "installed",
          message: null,
          finishedAt: new Date(startedAt + 90_000).toISOString(),
        },
      },
      "0.2.1",
    );
    mockApi({
      "GET /updates": () =>
        new Promise<UpdatesResponse>((resolve) => setTimeout(() => resolve(installed), 2_000)),
    });
    renderAs("admin", <UpdateButton />);
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Updated to 0.2.1");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("takes a status answer whose body stalls for a timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(KEY, JSON.stringify(startAttempt("0.2.1", reply(STATUS), Date.now())));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: RequestInit = {}) => {
        if (new URL(input, "http://localhost").pathname !== "/api/v1/updates") {
          return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), {
            status: 404,
          });
        }
        // The headers of a 200, then a body that never comes: an abort ends it, as in a browser.
        const body = new ReadableStream({
          start: (controller) =>
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason)),
        });
        return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    renderAs("admin", <UpdateButton />);
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toMatchObject({
      outage: true,
      lastError: "The CRM did not answer in time.",
    });
  });

  it("says that an attempt did not start when a status answered without it until the deadline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ ...startAttempt("0.2.1", reply(STATUS), Date.now() - 50_000), reason: "Bad gateway" }),
    );
    mockApi({ "GET /updates": () => reply({ ...STATUS, available: AVAILABLE }) });
    renderAs("admin", <UpdateButton />);
    expect(await screen.findByRole("button", { name: "Installing 0.2.1…" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(toast.error).toHaveBeenCalledWith("The installation did not start", {
      description: "Bad gateway",
    });
    // Normal polling shows what runs: the update is still available.
    expect(await screen.findByRole("button", { name: "Update available · 0.2.1" })).toBeInTheDocument();
  });

  it("stops every automatic status request after a sign-in redirect and keeps the installation", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const signIn = [
      () =>
        new Response("<!doctype html><title>Sign in</title>", { headers: { "content-type": "text/html" } }),
      () => new Response(null, { status: 302, headers: { location: "https://sso.example.org/login" } }),
    ];
    for (const answer of signIn) {
      sessionStorage.setItem(KEY, JSON.stringify(startAttempt("0.2.1", reply(STATUS), Date.now())));
      const calls = mockApi({ "GET /updates": answer });
      const statusCalls = () => calls.filter((call) => call.url.pathname === "/api/v1/updates");
      const view = renderAs("admin", <UpdateButton />);
      await waitFor(() => expect(statusCalls()).toHaveLength(1));
      // No interval, focus or reconnect request, and the 60 s deadline does not forget the attempt.
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
      focusAndReconnect();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(statusCalls()).toHaveLength(1);
      expect(JSON.parse(sessionStorage.getItem(KEY)!)).toMatchObject({ version: "0.2.1", confirmed: false });
      expect(screen.getByRole("button", { name: "Installing 0.2.1…" })).toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it.each([
    ["an empty body", () => new Response("", { status: 202 })],
    [
      "a body that breaks off",
      () =>
        new Response(
          new ReadableStream({ start: (controller) => controller.error(new TypeError("network error")) }),
          { status: 202 },
        ),
    ],
  ])("follows an installation the CRM accepted (202) with %s", async (_, accepted) => {
    mockApi({
      "GET /updates": () => reply({ ...STATUS, available: AVAILABLE }),
      "POST /updates/install": accepted,
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Update available · 0.2.1" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Install now" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Install" }));
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(KEY)!)).toMatchObject({ confirmed: true }));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a newer release in place of an old failure, with the failure as a line", async () => {
    mockApi({
      "GET /updates": () =>
        reply({
          ...STATUS,
          available: { ...AVAILABLE, version: "0.2.2" },
          last: {
            version: "0.2.1",
            result: "rolled-back",
            message: "migrate failed. 0.2.0 runs again.",
            finishedAt: new Date().toISOString(),
          },
        }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Update available · 0.2.2" }));
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByText("0.2.1 failed: migrate failed. 0.2.0 runs again.")).toBeInTheDocument();
    expect(within(popover).getByRole("button", { name: "Install now" })).toBeInTheDocument();
  });

  it("says why a check failed instead of up to date", async () => {
    mockApi({
      "GET /updates": () => reply(STATUS),
      "POST /updates/check": () => reply({ ...STATUS, error: "ghcr.io did not answer in time" }),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdateButton />);
    await user.click(await screen.findByRole("button", { name: "Up to date · 0.2.0" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Last check failed: ghcr.io did not answer in time"),
    );
    expect(toast.success).not.toHaveBeenCalled();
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

  it("keeps the choice when the update service did not take it", async () => {
    mockApi({
      "GET /updates": () => reply(STATUS),
      "POST /updates/channel": () => reply(null),
    });
    const user = userEvent.setup();
    renderAs("admin", <UpdatesSection />);
    await user.click(await screen.findByRole("radio", { name: "Preview" }));
    await user.click(screen.getByRole("button", { name: "Save channel" }));
    // The form's error, next to the section's note that the service is unreachable.
    await waitFor(() =>
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContain(
        "The update service is not reachable.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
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
