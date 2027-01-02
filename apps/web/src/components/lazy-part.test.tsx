import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { lazyPart } from "./lazy-part";

const file = { Greeting: ({ name }: { name: string }) => <p>Hello {name}</p> };

describe("lazyPart", () => {
  it("shows the part once its file is there", async () => {
    const Greeting = lazyPart(() => Promise.resolve(file), "Greeting", { loading: <p>Wait</p> });
    render(<Greeting name="Mia" />);
    expect(screen.getByText("Wait")).toBeInTheDocument();
    expect(await screen.findByText("Hello Mia")).toBeInTheDocument();
  });

  it("keeps the rest of the page and its typed text when the file is gone", async () => {
    const Greeting = lazyPart<typeof file, "Greeting">(() => Promise.reject(new Error("gone")), "Greeting");
    const page = (
      <>
        <input aria-label="Note" />
        <Greeting name="Mia" />
      </>
    );
    const { rerender } = render(page);
    await userEvent.type(screen.getByLabelText("Note"), "Draft");
    expect(await screen.findByRole("alert")).toHaveTextContent("This part could not be loaded.");
    rerender(page);
    expect(screen.getByLabelText("Note")).toHaveValue("Draft");
  });

  it("tries again after a failed preload", async () => {
    const load = vi.fn<() => Promise<typeof file>>().mockRejectedValueOnce(new Error("offline"));
    load.mockResolvedValue(file);
    const Greeting = lazyPart(load, "Greeting");
    Greeting.preload();
    await Promise.resolve();
    await Promise.resolve();
    render(<Greeting name="Mia" />);
    expect(await screen.findByText("Hello Mia")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
