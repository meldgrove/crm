import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { SetupGuide } from "./setup-guide";
import { InviteDialog } from "./invite-dialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows setup progress and keeps email settings with superadmins", async () => {
  const invite = vi.fn();
  renderWithApp(
    <SetupGuide
      setup={{ branding: true, email: false, staff: false, teams: false, imports: false, provider: null }}
      invite={invite}
    />,
    { role: "admin" },
  );
  expect(await screen.findByText("Set up your CRM · 1 of 5")).toBeInTheDocument();
  expect(screen.getByText(/Ask a superadmin/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Import existing/ })).toHaveAttribute(
    "href",
    "/admin/import-export",
  );
  await userEvent.click(screen.getByText(/Invite a colleague/));
  expect(invite).toHaveBeenCalledOnce();
});

it("requires confirmation for the current subject and email before linking", async () => {
  const user = userEvent.setup();
  const provider = {
    revision: "00000000-0000-4000-8000-000000000022",
    issuer: "https://id.example.org",
    clientId: "crm",
  };
  const calls = stubApi({
    "GET /teams": () => ({ items: [] }),
    "POST /users": () => ({ user: { hasSso: true, email: "new@example.org" } }),
  });
  renderWithApp(<InviteDialog open provider={provider} onOpenChange={() => {}} />, { role: "admin" });
  await user.type(await screen.findByLabelText("Name"), "New");
  await user.type(screen.getByLabelText("Email"), "new@example.org");
  const subject = screen.getByLabelText(/Provider account ID/);
  await user.type(subject, "sub");
  const submit = screen.getByRole("button", { name: "Send invitation" });
  expect(submit).toBeDisabled();
  await user.click(screen.getByText(/I verified/));
  expect(submit).toBeEnabled();
  await user.type(subject, "2");
  expect(submit).toBeDisabled();
  await user.click(screen.getByText(/I verified/));
  await user.click(submit);
  await waitFor(() =>
    expect(calls.find((c) => c.path === "/users")?.body).toMatchObject({
      identity: { subject: "sub2", revision: provider.revision },
    }),
  );
  expect(await screen.findByText(/Account linked/)).toBeInTheDocument();
});
