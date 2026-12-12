import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Me } from "@crm/shared/api/me";
import { meQuery } from "@/hooks/use-me";
import { renderWithApp, stubApi, testMe } from "@/components/records/test-utils";
import { AccountPage } from "./account-page";

afterEach(() => vi.unstubAllGlobals());

describe("AccountPage", () => {
  it("has appearance, keyboard shortcuts and About under Preferences", async () => {
    const me = testMe();
    const calls = stubApi({
      "PATCH /me": () => ({ ...me, preferences: { ...me.preferences, theme: "dark" } }),
    });
    const user = userEvent.setup();
    const { queryClient } = renderWithApp(<AccountPage tab="preferences" />);

    expect(await screen.findByRole("button", { name: "Save preferences" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /single letters/ })).toBeChecked();
    expect(screen.getByRole("link", { name: /Meldgrove on GitHub/ })).toHaveAttribute(
      "href",
      "https://github.com/meldgrove/crm",
    );
    expect(screen.getByText(/CRM is part of Meldgrove/)).toBeInTheDocument();

    // The same appearance as the user menu: saved with the preferences at once.
    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")).toBeDefined());
    expect(calls.find((call) => call.method === "PATCH")!.body).toEqual({ preferences: { theme: "dark" } });
    expect(queryClient.getQueryData<Me>(meQuery.queryKey)!.preferences.theme).toBe("dark");
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
  });
});
