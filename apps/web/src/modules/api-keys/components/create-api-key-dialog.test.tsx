import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CreateApiKeyDialog, expiryToIso, scopesForRole } from "./create-api-key-dialog";

const now = new Date("2026-03-01T12:00:00Z");

describe("expiryToIso", () => {
  it("maps the expiry choices to expiresAt", () => {
    expect(expiryToIso("never", "", now)).toBeNull();
    expect(expiryToIso("365", "", now)).toBeUndefined();
    expect(expiryToIso("30", "", now)).toBe("2026-03-31T12:00:00.000Z");
    expect(expiryToIso("90", "", now)).toBe("2026-05-30T12:00:00.000Z");
  });

  it("uses the end of a chosen day and rejects past or missing dates", () => {
    const iso = expiryToIso("custom", "2026-04-10", now) as string;
    expect(new Date(iso).getTime()).toBe(new Date("2026-04-10T23:59:59").getTime());
    expect(expiryToIso("custom", "", now)).toBe("invalid");
    expect(expiryToIso("custom", "2026-02-01", now)).toBe("invalid");
  });
});

describe("scopesForRole", () => {
  it("drops write scopes for viewer keys only", () => {
    expect(scopesForRole("viewer", ["contacts:read", "contacts:write", "deals:read"])).toEqual([
      "contacts:read",
      "deals:read",
    ]);
    expect(scopesForRole("member", ["contacts:read", "contacts:write"])).toEqual([
      "contacts:read",
      "contacts:write",
    ]);
  });
});

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CreateApiKeyDialog open onOpenChange={() => undefined} />
    </QueryClientProvider>,
  );
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("CreateApiKeyDialog", () => {
  beforeEach(() => {
    // Radix measures elements; jsdom has no ResizeObserver.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("creates a key and shows its token once, hidden until shown", async () => {
    const token = "crm_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        token,
        apiKey: { id: "6c1f0c1e-1b7a-4f7e-9a51-2f3a6b7c8d9e", name: "Sync", scopes: ["contacts:read"] },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText("Name"), "Sync");
    await user.click(screen.getByRole("checkbox", { name: "Contacts: Read" }));
    await user.click(screen.getByRole("button", { name: "Create" }));

    const field = await screen.findByDisplayValue(token);
    expect(field).toHaveAttribute("readonly");
    expect(field).toHaveAttribute("type", "password");
    expect(screen.getByText(/only time the key is shown/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(token);
    expect(field).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(field).toHaveAttribute("type", "text");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/api-keys");
    expect(JSON.parse(init.body as string)).toEqual({
      name: "Sync",
      description: null,
      role: "member",
      scopes: ["contacts:read"],
    });
  });

  it("shows field errors and keeps the input", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(422, {
          error: {
            code: "validation_error",
            message: "Check the highlighted fields",
            fields: { scopes: ["Choose at least one scope"] },
          },
        }),
      ),
    );
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText("Name"), "Report export");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("Choose at least one scope")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Report export");
  });

  it("keeps viewer keys to read scopes", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("checkbox", { name: "Deals: Write" }));
    expect(screen.getByRole("checkbox", { name: "Deals: Write" })).toBeChecked();
    await user.click(screen.getByLabelText(/^Viewer/));
    expect(screen.getByRole("checkbox", { name: "Deals: Write" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Deals: Write" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Deals: Read" })).toBeEnabled();
  });
});
