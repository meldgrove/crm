import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Webhook } from "@crm/shared/api/webhooks";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { WebhookDialog } from "./webhook-dialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const WEBHOOK: Webhook = {
  id: "6a3a4ad8-5b55-4d0a-8f16-1d2b6f9b0c11",
  name: "Automation",
  urlHint: "https://hooks.example.org",
  topics: ["*"],
  isActive: true,
  status: "active",
  consecutiveFailures: 0,
  failureThreshold: 20,
  disabledAt: null,
  lastDelivery: null,
  createdBy: null,
  createdAt: "2026-11-24T08:00:00.000Z",
  updatedAt: "2026-11-24T08:00:00.000Z",
};
const NEW_URL = "https://hooks.example.org/in/token";

describe("WebhookDialog", () => {
  it("shows only the saved URL's server, keeps the URL when left alone and replaces it", async () => {
    const path = `/webhooks/${WEBHOOK.id}`;
    const calls = stubApi({ [`PATCH ${path}`]: () => WEBHOOK });
    const onOpenChange = vi.fn();
    renderWithApp(<WebhookDialog open webhook={WEBHOOK} onOpenChange={onOpenChange} />, { role: "admin" });
    const user = userEvent.setup();
    expect(await screen.findByText("Stored (https://hooks.example.org)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Replace" }));
    const input = screen.getByLabelText("Endpoint URL");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveValue("");
    await user.type(input, NEW_URL);
    await user.click(screen.getByRole("button", { name: "Save" }));
    const saved = { name: "Automation", topics: ["*"], isActive: true };
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
        saved,
        { ...saved, url: NEW_URL },
      ]),
    );
  });

  it("asks for a URL that can't be read again", async () => {
    stubApi({});
    renderWithApp(<WebhookDialog open webhook={{ ...WEBHOOK, urlHint: null }} onOpenChange={vi.fn()} />, {
      role: "admin",
    });
    expect(await screen.findByLabelText("Endpoint URL")).toHaveValue("");
    expect(screen.queryByText(/Stored/)).not.toBeInTheDocument();
  });
});
