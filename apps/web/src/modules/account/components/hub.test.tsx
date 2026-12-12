import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi, testMe } from "@/components/records/test-utils";
import { HubConsentPage, HubConnectionsCard } from "./hub";

afterEach(() => vi.unstubAllGlobals());

const hubOrigin = "https://hub.example.org";

describe("Hub connections", () => {
  it("shows the CRM identity, Hub address and limits before an explicit decision", async () => {
    const me = testMe();
    const calls = stubApi({
      "GET /me/hub/consent/example": () => ({
        account: me.user,
        crmOrigin: "https://crm.example.org",
        hubOrigin,
        proof: "approval",
      }),
      "POST /me/hub/consent": () => new Response(null, { status: 403 }),
    });
    const user = userEvent.setup();
    renderWithApp(<HubConsentPage requestId="example" />);
    expect(await screen.findByText(hubOrigin)).toBeInTheDocument();
    expect(screen.getByText(/robin@example.org/)).toBeInTheDocument();
    expect(screen.getByText(/up to ten names/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow contact lookup" })).toBeEnabled();
    expect(calls).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ proof: "approval", approve: false }));
  });

  it("cannot approve an expired request", async () => {
    stubApi({});
    renderWithApp(<HubConsentPage requestId="expired" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer available");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("revokes an individual connection from Security and refreshes the list", async () => {
    let active = true;
    const calls = stubApi({
      "GET /me/hub": () => ({
        items: active
          ? [{ id: "one", hubOrigin, createdAt: "2026-01-01T10:00:00Z", expiresAt: "2026-01-31T10:00:00Z" }]
          : [],
      }),
      "DELETE /me/hub/one": () => {
        active = false;
        return { ok: true };
      },
    });
    const user = userEvent.setup();
    renderWithApp(<HubConnectionsCard />);
    await user.click(await screen.findByRole("button", { name: "Revoke access" }));
    await waitFor(() => expect(screen.queryByText(hubOrigin)).toBeNull());
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE", "GET"]);
  });
});
