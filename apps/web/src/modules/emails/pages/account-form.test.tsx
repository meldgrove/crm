import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EmailAccount } from "@crm/shared/api/email-accounts";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { AccountForm, nextPort } from "./account-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ACCOUNT: EmailAccount = {
  id: "00000000-0000-4000-8000-0000000000e1",
  name: "Office",
  team: null,
  isDefault: true,
  isActive: true,
  fromName: "Example Association",
  fromEmail: "office@example.org",
  replyTo: null,
  smtpHost: "smtp.example.org",
  smtpPort: 587,
  smtpSecurity: "starttls",
  smtpUser: "office",
  hasSmtpPassword: true,
  sendRatePerMinute: 120,
  imapEnabled: false,
  imapHost: null,
  imapPort: 993,
  imapSecurity: "tls",
  imapUser: null,
  hasImapPassword: false,
  imapMailbox: "INBOX",
  imapLastPolledAt: null,
  trustedAuthservId: null,
  hasInboundSecret: false,
  inboundUrl: "http://localhost:3000/api/v1/inbound-email/x",
  eventsUrl: "http://localhost:3000/api/v1/email-events/x",
  lastInboundAt: null,
  lastInboundError: null,
  lastTestedAt: null,
  lastTestError: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

function renderForm(account: EmailAccount | null, onDone = vi.fn()) {
  return renderWithApp(
    <Dialog open>
      <DialogContent>
        <AccountForm account={account} onDone={onDone} />
      </DialogContent>
    </Dialog>,
    { role: "admin" },
  );
}

describe("AccountForm", () => {
  it("keeps a saved password unless it is replaced or removed", async () => {
    const calls = stubApi({
      "GET /teams": () => ({ items: [] }),
      [`PATCH /email-accounts/${ACCOUNT.id}`]: () => ACCOUNT,
    });
    const onDone = vi.fn();
    renderForm(ACCOUNT, onDone);
    const user = userEvent.setup();
    expect(await screen.findByText("Saved. Leave empty to keep it.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const first = calls.find((call) => call.method === "PATCH")!.body as Record<string, unknown>;
    expect(first).not.toHaveProperty("smtpPassword");
    expect(first).toMatchObject({
      smtpHost: "smtp.example.org",
      smtpPort: 587,
      teamId: null,
      isDefault: true,
    });

    await user.click(screen.getByRole("button", { name: "Remove saved password" }));
    expect(screen.getByText("The saved password will be removed.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(2));
    const second = calls.filter((call) => call.method === "PATCH")[1]!.body as Record<string, unknown>;
    expect(second.smtpPassword).toBeNull();
  });

  it("shows the server's field errors", async () => {
    stubApi({
      "GET /teams": () => ({ items: [] }),
      "POST /email-accounts": () =>
        new Response(
          JSON.stringify({
            error: {
              code: "validation_error",
              message: "Check",
              fields: { imapHost: ["Enter the IMAP server"] },
            },
          }),
          { status: 422 },
        ),
    });
    renderForm(null);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Name"), "Log");
    await user.click(screen.getByRole("switch", { name: "Read logged mail over IMAP" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter the IMAP server")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Log");
  });
});

describe("nextPort", () => {
  it("follows the security choice unless the port was changed by hand", () => {
    const ports = { tls: 465, starttls: 587, none: 25 };
    expect(nextPort("587", "starttls", "tls", ports)).toBe("465");
    expect(nextPort("2525", "starttls", "tls", ports)).toBe("2525");
    expect(nextPort("", "tls", "starttls", ports)).toBe("587");
  });
});
