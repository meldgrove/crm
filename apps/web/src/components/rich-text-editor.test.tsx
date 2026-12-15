import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LocaleContext } from "@/i18n";
import { isAllowedLink, RichTextEditor } from "./rich-text-editor";

beforeAll(() => {
  // ProseMirror measures selections; jsdom has no layout.
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) };
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
});
afterEach(cleanup);

function Controlled(props: { initial: string; onChange?: (html: string) => void; withFields?: boolean }) {
  const [value, setValue] = useState(props.initial);
  return (
    <LocaleContext.Provider value="en">
      <RichTextEditor
        value={value}
        onChange={(html) => {
          setValue(html);
          props.onChange?.(html);
        }}
        aria-label="Message"
        mergeFields={
          props.withFields ? [{ key: "contact.firstName", label: "First name", group: "contact" }] : undefined
        }
      />
      <button type="button" onClick={() => setValue("<p>Replaced</p>")}>
        replace
      </button>
    </LocaleContext.Provider>
  );
}

describe("RichTextEditor", () => {
  it("shows the value in an accessible text box with a formatting toolbar", () => {
    render(<Controlled initial="<p>Hello <strong>world</strong></p>" />);
    const box = screen.getByRole("textbox", { name: "Message" });
    expect(box).toHaveAttribute("aria-multiline", "true");
    expect(box.innerHTML).toContain("<strong>world</strong>");
    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    for (const name of [
      "Bold",
      "Italic",
      "Underline",
      "Heading",
      "Bulleted list",
      "Numbered list",
      "Quote",
      "Link",
    ]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(toolbar).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert field" })).not.toBeInTheDocument();
  });

  it("formats with the toolbar and reports HTML", async () => {
    const onChange = vi.fn();
    render(<Controlled initial="<p>Hello</p>" onChange={onChange} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Bulleted list" }));
    await waitFor(() => expect(onChange.mock.calls.at(-1)?.[0]).toBe("<ul><li><p>Hello</p></li></ul>"));
    expect(screen.getByRole("button", { name: "Bulleted list" })).toHaveAttribute("aria-pressed", "true");
  });

  it("returns focus to the message before the next keystroke can insert the same field again", async () => {
    const onChange = vi.fn();
    render(<Controlled initial="<p>Hi </p>" onChange={onChange} withFields />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Insert field" }));
    const option = await screen.findByRole("menuitem", { name: /First name/ });
    // A space typed before the next animation frame must go to the editor.
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    try {
      await user.click(option);
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    } finally {
      frame.mockRestore();
    }
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("{{contact.firstName}}")),
    );
  });

  it("takes a new value from outside without reporting it back", async () => {
    const onChange = vi.fn();
    render(<Controlled initial="<p>Old</p>" onChange={onChange} />);
    await act(async () => {
      screen.getByRole("button", { name: "replace" }).click();
    });
    expect(screen.getByRole("textbox", { name: "Message" }).textContent).toBe("Replaced");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("isAllowedLink", () => {
  it("allows web, mailto and merge-field links only", () => {
    expect(isAllowedLink("https://example.org/a?b=c")).toBe(true);
    expect(isAllowedLink("mailto:ada@example.org")).toBe(true);
    expect(isAllowedLink("{{unsubscribe.url}}")).toBe(true);
    expect(isAllowedLink("javascript:alert(1)")).toBe(false);
    expect(isAllowedLink("/relative")).toBe(false);
    expect(isAllowedLink("https://example.org/a b")).toBe(false);
  });
});
