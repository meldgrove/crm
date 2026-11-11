import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { AddToSegmentButton } from "./add-to-segment";

const A = "00000000-0000-4000-8000-0000000000c1";
const B = "00000000-0000-4000-8000-0000000000c2";
const MINE = "00000000-0000-4000-8000-0000000000d1";
const READ_ONLY = "00000000-0000-4000-8000-0000000000d2";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function routes() {
  return {
    "GET /segments": () => ({
      items: [
        { id: MINE, name: "Volunteers", type: "static", access: "write", memberCount: 3 },
        { id: READ_ONLY, name: "Board", type: "static", access: "read", memberCount: 2 },
      ],
      total: 2,
      page: 1,
      pageSize: 200,
    }),
    [`POST /segments/${MINE}/members`]: () => ({ changed: 1, skipped: [B], memberCount: 4 }),
    "POST /segments": () => ({
      id: "00000000-0000-4000-8000-0000000000d3",
      name: "Gala guests",
      memberCount: 2,
    }),
  };
}

describe("AddToSegmentButton", () => {
  it("adds the selected contacts to a static segment the person can change", async () => {
    const calls = stubApi(routes());
    renderWithApp(<AddToSegmentButton contactIds={[A, B]} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add to segment" }));
    const dialog = await screen.findByRole("dialog", { name: "Add 2 contacts to a segment" });
    await user.click(within(dialog).getByRole("combobox", { name: "Segment" }));
    expect(screen.queryByRole("option", { name: "Board" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "Volunteers" }));
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const post = calls.find((call) => call.method === "POST");
    expect(post).toMatchObject({ path: `/segments/${MINE}/members`, body: { contactIds: [A, B] } });
  });

  it("creates a new static segment with the contacts", async () => {
    const calls = stubApi(routes());
    renderWithApp(<AddToSegmentButton contactIds={[A, B]} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add to segment" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("combobox", { name: "Segment" }));
    await user.click(await screen.findByRole("option", { name: "New static segment" }));
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(await within(dialog).findByText("Enter a name.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Name of the new segment"), "Gala guests");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST" && call.path === "/segments")).toBe(true),
    );
    expect(calls.find((call) => call.path === "/segments" && call.method === "POST")?.body).toEqual({
      name: "Gala guests",
      type: "static",
      contactIds: [A, B],
    });
  });

  it("is hidden from viewers", async () => {
    stubApi(routes());
    renderWithApp(
      <>
        <p>Selected</p>
        <AddToSegmentButton contactIds={[A]} />
      </>,
      { role: "viewer" },
    );
    expect(await screen.findByText("Selected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to segment" })).not.toBeInTheDocument();
  });
});
