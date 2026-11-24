import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SystemEmail } from "@crm/shared/api/system-email";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { SystemEmailCard } from "./system-email-card";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const EMPTY: SystemEmail = {
  hasSmtpUrl: false,
  smtpUrlHint: null,
  smtpUrlReadable: true,
  from: null,
  sender: { name: "Meldgrove CRM", email: "no-reply@crm.example.org" },
  environment: [],
};
const SAVED: SystemEmail = {
  ...EMPTY,
  hasSmtpUrl: true,
  smtpUrlHint: "smtps://…@smtp.example.org:465",
  from: "Example Nonprofit <crm@example.org>",
  sender: { name: "Example Nonprofit", email: "crm@example.org" },
};
const URL = "smtps://user:secret@smtp.example.org:465";

describe("SystemEmailCard", () => {
  it("saves the URL, hides it afterwards and keeps it when only the sender changes", async () => {
    const calls = stubApi({
      "GET /system-email": () => EMPTY,
      "PUT /system-email": () => SAVED,
      "POST /system-email/test": () => ({ ok: true, message: "sent" }),
    });
    renderWithApp(<SystemEmailCard />, { role: "admin" });
    const user = userEvent.setup();
    const input = await screen.findByLabelText("SMTP URL");
    expect(input).toHaveAttribute("type", "password");
    expect(screen.getByText(/Meldgrove CRM <no-reply@crm.example.org>/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send test email" })).toBeDisabled();
    await user.type(input, URL);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Stored (smtps://…@smtp.example.org:465)")).toBeInTheDocument();
    expect(screen.queryByDisplayValue(URL)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Sender")).toHaveValue("Example Nonprofit <crm@example.org>");

    await user.click(screen.getByRole("button", { name: "Save" }));
    const bodies = () => calls.filter((call) => call.method === "PUT").map((call) => call.body);
    await waitFor(() =>
      expect(bodies()).toEqual([
        { smtpUrl: URL, from: null },
        { from: "Example Nonprofit <crm@example.org>" },
      ]),
    );
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    await waitFor(() => expect(calls.some((call) => call.path === "/system-email/test")).toBe(true));
  });

  it("removes the saved URL and shows the server's field errors", async () => {
    const calls = stubApi({
      "GET /system-email": () => SAVED,
      "PUT /system-email": () =>
        new Response(
          JSON.stringify({
            error: {
              code: "validation_error",
              message: "Check",
              fields: { from: ["Enter an address"], smtpUrl: ["The URL has no server name"] },
            },
          }),
          { status: 422 },
        ),
    });
    renderWithApp(<SystemEmailCard />, { role: "admin" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter an address")).toBeInTheDocument();
    expect(screen.getByText("The URL has no server name")).toBeInTheDocument();
    expect(calls.find((call) => call.method === "PUT")!.body).toMatchObject({ smtpUrl: null });
  });

  it("names the variables that can be deleted, and a URL that can't be read", async () => {
    stubApi({
      "GET /system-email": () => ({
        ...SAVED,
        smtpUrlReadable: false,
        environment: [
          { name: "SMTP_URL", state: "ignored" },
          { name: "MAIL_FROM", state: "ignored" },
        ],
      }),
    });
    renderWithApp(<SystemEmailCard />, { role: "admin" });
    expect(await screen.findByText(/no longer read: SMTP_URL, MAIL_FROM/)).toBeInTheDocument();
    expect(screen.getByText(/can't be read with this server's ENCRYPTION_KEY/)).toBeInTheDocument();
  });

  it("says when a variable was not taken over", async () => {
    stubApi({
      "GET /system-email": () => ({ ...EMPTY, environment: [{ name: "SMTP_URL", state: "not_copied" }] }),
    });
    renderWithApp(<SystemEmailCard />, { role: "admin" });
    expect(await screen.findByText(/not taken over: SMTP_URL/)).toBeInTheDocument();
  });
});
