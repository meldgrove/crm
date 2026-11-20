import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Me } from "@crm/shared/api/me";
import { meQuery } from "@/hooks/use-me";
import { PreferencesForm } from "./preferences-form";

const ME: Me = {
  user: {
    id: "8f5e2d4c-1b6a-4c3e-9a7d-2f1e0b9c8d7a",
    name: "Robin Example",
    email: "robin@example.org",
    role: "member",
    image: null,
    twoFactorEnabled: false,
  },
  teams: [],
  preferences: {
    locale: "en",
    timeZone: "UTC",
    dateFormat: "iso",
    numberFormat: "1,234.56",
    theme: "system",
  },
  organization: {
    name: "Example",
    defaultCurrency: "EUR",
    defaultTimeZone: "UTC",
    defaultLocale: "en",
    brandColor: "#2563eb",
    logoUrl: "",
  },
  security: { hasPassword: true, hasSso: false, twoFactorRequired: false },
};

const NOW = new Date(Date.UTC(2026, 11, 31, 14, 30));

beforeAll(() => {
  // Radix Select needs these browser APIs, which jsdom lacks.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(meQuery.queryKey, ME);
  render(
    <QueryClientProvider client={client}>
      <PreferencesForm now={NOW} />
    </QueryClientProvider>,
  );
  return client;
}

describe("PreferencesForm", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows examples of the current formats and updates them while choosing", async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.getByTestId("date-example")).toHaveTextContent("2026-12-31 14:30");
    expect(screen.getByTestId("number-example")).toHaveTextContent("1,234,567.89");
    expect(screen.getByTestId("locale-example")).toHaveTextContent("3 days ago");
    expect(screen.getByRole("button", { name: "Save preferences" })).toBeDisabled();

    await user.click(screen.getByRole("combobox", { name: "Date format" }));
    await user.click(await screen.findByRole("option", { name: /Month\/day\/year/ }));
    expect(screen.getByTestId("date-example")).toHaveTextContent("12/31/2026 02:30 PM");

    await user.click(screen.getByRole("combobox", { name: "Number format" }));
    await user.click(await screen.findByRole("option", { name: "1.234.567,89" }));
    expect(screen.getByTestId("number-example")).toHaveTextContent("1.234.567,89");
    expect(screen.getByRole("button", { name: "Save preferences" })).toBeEnabled();

    await user.click(screen.getByRole("combobox", { name: "Language" }));
    await user.click(await screen.findByRole("option", { name: "Deutsch" }));
    expect(screen.getByTestId("locale-example")).toHaveTextContent("vor 3 Tagen");
  });

  it("saves language, formats and time zone and updates the signed-in person", async () => {
    const user = userEvent.setup();
    const saved: Me = { ...ME, preferences: { ...ME.preferences, dateFormat: "day-first" } };
    fetchMock.mockResolvedValue(new Response(JSON.stringify(saved), { status: 200 }));
    const client = setup();

    // Appearance has its own card, which saves at once: this form leaves it alone.
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Date format" }));
    await user.click(await screen.findByRole("option", { name: /Day\/month\/year/ }));
    await user.click(screen.getByRole("button", { name: "Save preferences" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("/api/v1/me");
    expect(init.method).toBe("PATCH");
    const { theme: _theme, ...formPreferences } = ME.preferences;
    expect(JSON.parse(String(init.body))).toEqual({
      preferences: { ...formPreferences, dateFormat: "day-first" },
    });
    await waitFor(() =>
      expect(client.getQueryData<Me>(meQuery.queryKey)?.preferences.dateFormat).toBe("day-first"),
    );
  });

  it("shows a field error from the server and keeps the input", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "validation_error",
            message: "Choose a time zone from the list",
            fields: { "preferences.timeZone": ["Choose a time zone from the list"] },
          },
        }),
        { status: 422 },
      ),
    );
    setup();
    await user.click(screen.getByRole("combobox", { name: "Number format" }));
    await user.click(await screen.findByRole("option", { name: "1.234.567,89" }));
    await user.click(screen.getByRole("button", { name: "Save preferences" }));
    expect(await screen.findByText("Choose a time zone from the list")).toBeInTheDocument();
    expect(screen.getByTestId("number-example")).toHaveTextContent("1.234.567,89");
  });
});
