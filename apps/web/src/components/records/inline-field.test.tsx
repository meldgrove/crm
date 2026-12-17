import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { ApiError } from "@/lib/api";
import { InlineField } from "./inline-field";
import { field, renderWithApp, unfinishedDate } from "./test-utils";

const email = field({ key: "email", kind: "email", label: "Email" });
const birthday = field({ key: "birthday", kind: "date", label: "Birthday" });

afterEach(() => cleanup());

function Editable({
  descriptor = email,
  initial,
  onSave,
  onReload,
}: {
  descriptor?: FieldDescriptor;
  initial: unknown;
  onSave: (value: unknown) => Promise<void>;
  onReload?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <InlineField
      field={descriptor}
      value={value}
      editable
      version={1}
      onReload={async () => onReload?.()}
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

  it("keeps the draft until the person reloads after a conflict", async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    const onSave = vi.fn().mockRejectedValue(new ApiError(409, "conflict", "Changed elsewhere"));
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} onReload={onReload} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "new@example.org{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(/Someone else changed this/);
    expect(screen.getByText("new@example.org")).toBeInTheDocument();
    expect(onReload).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Edit Email/ })).toHaveTextContent("ada@example.org");
  });

  it("keeps a multi-select draft open when reloading a newer version fails", async () => {
    const user = userEvent.setup();
    const topics = field({
      kind: "multi_select",
      key: "custom.topics",
      label: "Topics",
      options: [{ label: "Water", value: "water", archived: false, color: "blue" }],
    });
    const onReload = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined);
    const onSave = vi.fn();
    let refresh: () => void;
    function Editor() {
      const [version, setVersion] = useState(1);
      refresh = () => setVersion(2);
      return (
        <InlineField
          editable
          field={topics}
          value={[]}
          version={version}
          onReload={onReload}
          onSave={onSave}
        />
      );
    }
    renderWithApp(<Editor />);
    await user.click(await screen.findByRole("button", { name: /Edit Topics/ }));
    const choice = await screen.findByRole("checkbox", { name: "Water" });
    await user.click(choice);
    act(() => refresh());
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("checkbox", { name: "Water" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows a field error of a 409 (an address another record uses) instead of reloading", async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    const onSave = vi.fn().mockRejectedValue(
      new ApiError(409, "conflict", "Another contact uses bo@example.org", {
        email: ["Another contact uses bo@example.org"],
      }),
    );
    renderWithApp(<Editable initial="ada@example.org" onSave={onSave} onReload={onReload} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Email/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "bo@example.org{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("Another contact uses bo@example.org");
    expect(onReload).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it.each(["12a", "1e400"])("rejects %s without saving", async (invalid) => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const amount = field({ key: "custom.budget", kind: "number", label: "Budget" });
    renderWithApp(<Editable descriptor={amount} initial={12} onSave={onSave} />);

    await user.click(await screen.findByRole("button", { name: /^Edit Budget/ }));
    const input = screen.getByRole("textbox", { name: "Edit Budget" });
    await user.clear(input);
    await user.type(input, invalid + "{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number");
    expect(onSave).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "40.5{Enter}");
    expect(onSave).toHaveBeenCalledWith(40.5);
  });

  it("shows a lock instead of an editor for locked fields", async () => {
    renderWithApp(
      <InlineField
        version={1}
        onReload={vi.fn()}
        field={email}
        value="ada@example.org"
        editable={false}
        locked
        onSave={vi.fn()}
      />,
    );
    expect(await screen.findByLabelText("You can't edit Email")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit Email/ })).not.toBeInTheDocument();
  });

  it("saves an amount as the person writes it and keeps the editor for an unclear one", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithApp(
      <Editable
        descriptor={field({ key: "amount", kind: "currency", label: "Amount" })}
        initial={null}
        onSave={onSave}
      />,
      { preferences: { numberFormat: "1.234,56" } },
    );
    await user.click(await screen.findByRole("button", { name: /^Edit Amount/ }));
    const input = screen.getByRole("textbox", { name: "Edit Amount" });
    await user.type(input, "12,500.00{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number in your number format");
    expect(onSave).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "12.500{Enter}");
    expect(onSave).toHaveBeenCalledWith(12500);
  });

  it("never reads an unfinished date as cleared", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithApp(<Editable descriptor={birthday} initial="1985-05-01" onSave={onSave} />);
    await user.click(await screen.findByRole("button", { name: /^Edit Birthday/ }));
    const input = screen.getByLabelText<HTMLInputElement>("Edit Birthday");
    // The browser empties the value while a part of the date is missing.
    unfinishedDate(input);
    fireEvent.blur(input);
    expect(await screen.findByRole("alert")).toHaveTextContent("Complete the date or clear it");
    expect(onSave).not.toHaveBeenCalled();

    unfinishedDate(input, false);
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null));
  });

  it("refuses a two-digit year, but lets go of an old one that was not changed", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithApp(<Editable descriptor={birthday} initial="0085-05-01" onSave={onSave} />);
    await user.click(await screen.findByRole("button", { name: /^Edit Birthday/ }));
    fireEvent.blur(screen.getByLabelText("Edit Birthday"));
    await user.click(await screen.findByRole("button", { name: /^Edit Birthday/ }));
    const input = screen.getByLabelText("Edit Birthday");
    fireEvent.change(input, { target: { value: "0086-05-01" } });
    fireEvent.blur(input);
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the year with four digits");
    expect(onSave).not.toHaveBeenCalled();
  });
});
