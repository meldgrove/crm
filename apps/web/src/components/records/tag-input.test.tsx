import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TagInput } from "./tag-input";
import { renderWithApp, stubApi } from "./test-utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Tags(props: { onEscape?: () => void }) {
  const [value, setValue] = useState<string[]>([]);
  return <TagInput aria-label="Tags" value={value} onChange={setValue} onEscape={props.onEscape} />;
}

describe("TagInput", () => {
  it("closes the suggestions after adding a tag, so they don't cover what follows", async () => {
    stubApi({ "GET /tags": () => ({ items: ["donor", "volunteer"] }) });
    const user = userEvent.setup();
    renderWithApp(<Tags />);

    const input = await screen.findByRole("combobox", { name: "Tags" });
    await user.click(input);
    expect(await screen.findByRole("option", { name: "donor" })).toBeInTheDocument();

    await user.type(input, "board{Enter}");
    expect(screen.getByText("board")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(input).toHaveAttribute("aria-expanded", "false");

    // An arrow key opens them again.
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("option", { name: "donor" })).toBeInTheDocument();
  });

  it("closes open suggestions on Escape before discarding", async () => {
    stubApi({ "GET /tags": () => ({ items: ["donor"] }) });
    const onEscape = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<Tags onEscape={onEscape} />);

    await user.click(await screen.findByRole("combobox", { name: "Tags" }));
    expect(await screen.findByRole("option", { name: "donor" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onEscape).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onEscape).toHaveBeenCalledOnce();
  });
});
