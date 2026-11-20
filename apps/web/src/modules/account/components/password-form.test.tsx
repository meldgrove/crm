import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PasswordForm } from "./password-form";

const changePassword = vi.fn(async () => ({ data: {}, error: null }));
vi.mock("@/lib/auth-client", () => ({ authClient: { changePassword: () => changePassword() } }));

describe("PasswordForm", () => {
  it("hides the passwords again after a saved change, even when one was shown", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PasswordForm />
      </QueryClientProvider>,
    );
    const field = () => screen.getByLabelText("New password");
    expect(field()).toHaveAttribute("type", "password");
    await user.type(screen.getByLabelText("Current password"), "old-password-1");
    await user.type(field(), "new-password-12");
    await user.type(screen.getByLabelText("Repeat new password"), "new-password-12");
    await user.click(screen.getAllByRole("button", { name: "Show" })[1]!);
    expect(field()).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledOnce());
    await waitFor(() => expect(field()).toHaveValue(""));
    expect(field()).toHaveAttribute("type", "password");
  });
});
