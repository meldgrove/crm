import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DialogClose, DialogTitle } from "@meldgrove/ui/dialog";
import { LocaleContext } from "@/i18n";
import { ApiError } from "@/lib/api";
import { hasUnsavedChanges } from "@/lib/unsaved";
import { DraftConflict, DraftDialog, useDraft } from "./draft";

afterEach(cleanup);

type Saved = { name: string };
type Send = (values: Saved) => Promise<Saved | void>;

function Editor({ saved, send, onSaved }: { saved: Saved; send?: Send; onSaved?: () => void }) {
  const draft = useDraft(saved, (source = saved) => ({ name: source.name }));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void draft.save(send!).then(onSaved, () => undefined);
      }}
    >
      <input
        aria-label="Name"
        value={draft.values.name}
        onChange={(event) => draft.set("name", event.target.value)}
      />
      <p>{draft.errors.name?.[0]}</p>
      <p>{draft.dirty ? "unsaved" : "saved"}</p>
      {draft.conflict ? <DraftConflict onReload={draft.reload} /> : null}
      <button type="button" onClick={draft.reset}>
        Reset
      </button>
      <button type="submit">Save</button>
    </form>
  );
}

const input = () => screen.getByLabelText("Name");
const conflict = () => screen.queryByText(/Someone else changed this/);

/** A save whose answer the test gives when it wants to. */
function pendingSave() {
  let answer!: (saved: Saved) => void;
  const send = vi.fn<Send>(() => new Promise((resolve) => (answer = resolve)));
  return { send, answer: (saved: Saved) => act(async () => answer(saved)) };
}

describe("a draft during and after its own save", () => {
  it("takes the server's answer, and not the old version the page still shows", async () => {
    const { send, answer } = pendingSave();
    const user = userEvent.setup();
    const old = { name: "Garden" };
    const { rerender } = render(<Editor saved={old} send={send} />);
    await user.type(input(), " club ");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(send).toHaveBeenCalledWith({ name: "Garden club " });
    await answer({ name: "Garden club" });
    expect(input()).toHaveValue("Garden club");
    expect(screen.getByText("saved")).toBeInTheDocument();

    // Typing goes on before the page has read its data again: that is no conflict.
    await user.type(input(), "s");
    expect(conflict()).toBeNull();
    rerender(<Editor saved={{ name: "Garden club" }} send={send} />);
    expect(conflict()).toBeNull();
    expect(input()).toHaveValue("Garden clubs");

    // Somebody else goes back to the old name: from here on that is news.
    rerender(<Editor saved={{ ...old }} send={send} />);
    expect(conflict()).not.toBeNull();
  });

  it("keeps what is typed while the save runs, and shows no conflict with itself", async () => {
    const { send, answer } = pendingSave();
    const user = userEvent.setup();
    const { rerender } = render(<Editor saved={{ name: "Garden" }} send={send} />);
    await user.type(input(), " club");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.type(input(), " Berlin");
    // The page reads the saved version before the save is through.
    rerender(<Editor saved={{ name: "Garden club" }} send={send} />);
    expect(conflict()).toBeNull();
    await answer({ name: "Garden club" });
    expect(conflict()).toBeNull();
    expect(input()).toHaveValue("Garden club Berlin");
    expect(screen.getByText("unsaved")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(input()).toHaveValue("Garden club");
  });

  it("keeps the text and shows the field errors when the server refuses", async () => {
    const user = userEvent.setup();
    const send: Send = () =>
      Promise.reject(new ApiError(422, "validation", "Check the form", { name: ["Taken"] }));
    render(<Editor saved={{ name: "Garden" }} send={send} />);
    await user.type(input(), " club");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Taken")).toBeInTheDocument();
    expect(input()).toHaveValue("Garden club");
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.queryByText("Taken")).toBeNull();
    expect(input()).toHaveValue("Garden");
  });
});

describe("DraftDialog", () => {
  function Page({ send }: { send?: Send }) {
    const [open, setOpen] = useState(true);
    return (
      <LocaleContext value="en">
        <DraftDialog open={open} onClose={() => setOpen(false)}>
          <DialogTitle>Edit</DialogTitle>
          <Editor saved={{ name: "Garden" }} send={send} onSaved={() => setOpen(false)} />
          <DialogClose>Cancel</DialogClose>
        </DraftDialog>
      </LocaleContext>
    );
  }

  it.each([
    ["Escape", (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
    [
      "Cancel",
      (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole("button", { name: "Cancel" })),
    ],
  ])("asks before %s drops typed text", async (_name, close) => {
    const user = userEvent.setup();
    render(<Page />);
    await user.type(input(), " club");
    await close(user);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(input()).toHaveValue("Garden club");
    await close(user);
    await user.click(await screen.findByRole("button", { name: "Close without saving" }));
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("closes without asking when nothing was typed, and after a save", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Page />);
    await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("Name")).toBeNull();
    unmount();

    render(<Page send={() => Promise.resolve({ name: "Garden club" })} />);
    await user.type(input(), " club");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
