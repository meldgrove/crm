import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { SettingsPage } from "./settings-page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SettingsPage", () => {
  it("leaves out the Updates card once the admin role is gone, as AdminUpdates drops the update status", async () => {
    stubApi({ "GET /settings": () => new Promise(() => undefined) });
    renderWithApp(<SettingsPage />, { role: "manager" });
    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText("Updates")).not.toBeInTheDocument();
  });
});
