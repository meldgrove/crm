import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { ApiError } from "@/lib/api";
import { InlineField } from "./inline-field";
import { field, renderWithApp } from "./test-utils";

const email = field({ key: "email", kind: "email", label: "Email" });

afterEach(() => cleanup());

function Editable({
  descriptor = email,
  initial,
  onSave,
  onConflict,
}: {
  descriptor?: FieldDescriptor;
  initial: unknown;
  onSave: (value: unknown) => Promise<void>;
  onConflict?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <InlineField
      field={descriptor}
      value={value}
      editable
      onConflict={onConflict}
      onSave={async (next) => {
        await onSave(next);
        setValue(next);
      }}
    />
  );
}

describe("InlineField", () => {
  it("saves with Enter and returns focus to the cell", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} />);

    const cell = await screen.findByRole("button", { name: /^Edit Email/ });
    // The name says what the button does and what it shows (WCAG 2.5.3).
    expect(cell).toHaveAccessibleName("Edit Email ada@example.org");
    cell.focus();
    await user.keyboard("{Enter}");
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    expect(input).toHaveValue("ada@example.org");
    await user.clear(input);
    await user.type(input, "ada.moreno@example.org{Enter}");

    expect(onSave).toHaveBeenCalledWith("ada.moreno@example.org");
    expect(await screen.findByText("ada.moreno@example.org")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: /^Edit Email/ })).toHaveFocus());
  });

  it("keeps the draft after a failed save and retries it", async () => {
    const user = userEvent.setup();
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError(422, "validation_error", "Invalid input", { email: ["Enter a valid email address"] }),
      )
      .mockResolvedValueOnce(undefined);
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "ada@example{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save Email: Enter a valid email address",
    );
    expect(screen.getByText("ada@example")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenLastCalledWith("ada@example");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /^Edit Email/ })).toHaveTextContent("ada@example");
  });

  it("discards a failed draft and restores the saved value", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockRejectedValue(new ApiError(403, "forbidden", "You may not change this field"));
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "new@example.org{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("You may not change this field");

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByRole("button", { name: /^Edit Email/ })).toHaveTextContent("ada@example.org");
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("discards with Escape and saves when leaving the editor", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithApp(
      <>
        <Editable initial="ada@example.org" onSave={onSave} />
        <button type="button">Next</button>
      </>,
    );

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    await user.type(screen.getByRole("textbox", { name: "Edit Email" }), "x{Escape}");
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Edit Email/ })).toHaveTextContent("ada@example.org");

    await user.click(screen.getByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "robin@example.org");
    await user.tab();
    expect(onSave).toHaveBeenCalledWith("robin@example.org");
  });

  it("reloads after a conflict", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    const onSave = vi.fn().mockRejectedValue(new ApiError(409, "conflict", "Changed elsewhere"));
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} onConflict={onConflict} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "new@example.org{Enter}");

    await waitFor(() => expect(onConflict).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Edit Email/ })).toHaveTextContent("ada@example.org");
  });

  it("shows a field error of a 409 (an address another record uses) instead of reloading", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    const onSave = vi.fn().mockRejectedValue(
      new ApiError(409, "conflict", "Another contact uses bo@example.org", {
        email: ["Another contact uses bo@example.org"],
      }),
    );
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} onConflict={onConflict} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "bo@example.org{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("Another contact uses bo@example.org");
    expect(onConflict).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("rejects an invalid number without saving", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const amount = field({ key: "custom.budget", kind: "number", label: "Budget" });
    renderWithApp(<Editable descriptor={amount} initial={12} onSave={onSave} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Budget/ }));
    const input = screen.getByRole("textbox", { name: "Edit Budget" });
    await user.clear(input);
    await user.type(input, "12a{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number");
    expect(onSave).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "40.5{Enter}");
    expect(onSave).toHaveBeenCalledWith(40.5);
  });

  it("shows a lock instead of an editor for locked fields", async () => {
    renderWithApp(
      <InlineField field={email} value="ada@example.org" editable={false} locked onSave={vi.fn()} />,
    );
    expect(await screen.findByLabelText("You can't edit Email")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit Email/ })).not.toBeInTheDocument();
  });
});
