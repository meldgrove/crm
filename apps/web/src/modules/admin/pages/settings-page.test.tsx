import { AdminUpdates } from "@/modules/updates/updates";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { SettingsPage } from "./settings-page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SettingsPage", () => {
  it("limits the switches to superadmins", async () => {
    stubApi({ "GET /settings": () => new Promise(() => undefined) });
    renderWithApp(<SettingsPage />, { role: "admin" });
    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText("Modules")).not.toBeInTheDocument();
  });

  it("keeps all switches usable after a change and confirms stopping scheduled reminders", async () => {
    const user = userEvent.setup();
    const modules = { events: true, mailings: true, automation: true, deals: true };
    const calls = stubApi({
      "GET /settings": () => new Promise(() => undefined),
      "PUT /modules/events": ({ body }) => ({ ...modules, events: (body as { enabled: boolean }).enabled }),
      "PUT /modules/automation": () => ({ ...modules, automation: false }),
    });
    renderWithApp(
      <AdminUpdates>
        <SettingsPage />
      </AdminUpdates>,
      { role: "superadmin" },
    );
    const events = await screen.findByRole("switch", { name: "Events" });
    expect(events).toBeChecked();
    await user.click(events);
    await waitFor(() => expect(events).not.toBeChecked());
    await user.click(events);
    await waitFor(() => expect(events).toBeChecked());
    const automation = screen.getByRole("switch", { name: "Automation" });
    await user.click(automation);
    expect(screen.getByText("Turn off event automation?")).toBeInTheDocument();
    expect(automation).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Turn off automation" }));
    await waitFor(() => expect(automation).not.toBeChecked());
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
      { enabled: false },
      { enabled: true },
      { enabled: false },
    ]);
  });

  it("leaves out the Updates card once the admin role is gone, as AdminUpdates drops the update status", async () => {
    stubApi({ "GET /settings": () => new Promise(() => undefined) });
    renderWithApp(<SettingsPage />, { role: "manager" });
    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText("Updates")).not.toBeInTheDocument();
  });
});
