import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { CheckIn } from "./check-in-page";
import { EVENT_ID, testEvent, testList, testRegistration } from "./test-fixtures";

const ada = testRegistration("00000000-0000-4000-8000-0000000000a1", "Ada Example");
const ben = testRegistration("00000000-0000-4000-8000-0000000000b1", "Ben Example", {
  status: "attended",
  checkedInAt: "2027-06-12T12:05:00.000Z",
});
const cleo = testRegistration("00000000-0000-4000-8000-0000000000c1", "Cleo Example", {
  status: "waitlisted",
});
const dan = testRegistration("00000000-0000-4000-8000-0000000000d1", "Dan Example", { status: "cancelled" });

function setup(role: "member" | "viewer" = "member") {
  const calls = stubApi({
    [`GET /events/${EVENT_ID}/registrations`]: (call) => {
      const q = call.url.searchParams.get("q");
      const items = [ada, ben, cleo, dan].filter(
        (item) => !q || item.contact.label.toLowerCase().includes(q),
      );
      return testList(items, { registered: 1, attended: 1, waitlisted: 1, cancelled: 1 });
    },
    [`POST /registrations/${ada.id}/check-in`]: () => ({ ...ada, status: "attended" }),
    [`POST /registrations/${cleo.id}/check-in`]: () => ({ ...cleo, status: "attended" }),
    [`POST /registrations/${ben.id}/undo-check-in`]: () => ({
      ...ben,
      status: "registered",
      checkedInAt: null,
    }),
  });
  renderWithApp(<CheckIn event={testEvent()} />, { role });
  return calls;
}

describe("door check-in page", () => {
  it("shows expected and checked-in counts and one-tap check-in for expected people", async () => {
    const calls = setup();
    expect(await screen.findByText("1 of 2 checked in")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    const adaRow = within(items[0]!);
    await userEvent.click(adaRow.getByRole("button", { name: "Check in: Ada Example" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST" && call.path.endsWith(`${ada.id}/check-in`))).toBe(
        true,
      ),
    );

    // Already checked in: undo.
    await userEvent.click(within(items[1]!).getByRole("button", { name: "Undo check-in: Ben Example" }));
    await waitFor(() =>
      expect(calls.some((call) => call.path.endsWith(`${ben.id}/undo-check-in`))).toBe(true),
    );

    // Not expected, but present: a secondary button; cancelled: no button.
    expect(within(items[2]!).getByText("Not expected")).toBeInTheDocument();
    expect(
      within(items[2]!).getByRole("button", { name: "Check in anyway: Cleo Example" }),
    ).toBeInTheDocument();
    expect(within(items[3]!).queryByRole("button")).not.toBeInTheDocument();
    expect(within(items[3]!).getByText("Cancelled")).toBeInTheDocument();
  });

  it("searches on the server", async () => {
    const calls = setup();
    await screen.findByText("Ada Example");
    await userEvent.type(screen.getByRole("searchbox", { name: "Search by name or email…" }), "cleo");
    await waitFor(() => expect(screen.queryByText("Ada Example")).not.toBeInTheDocument());
    expect(screen.getByText("Cleo Example")).toBeInTheDocument();
    const last = calls.filter((call) => call.path.endsWith("/registrations")).at(-1)!;
    expect(last.url.searchParams.get("q")).toBe("cleo");
    expect(last.url.searchParams.get("sort")).toBe("name");
  });

  it("offers no check-in buttons to viewers", async () => {
    setup("viewer");
    await screen.findByText("Ada Example");
    expect(screen.queryByRole("button", { name: /Check in/ })).not.toBeInTheDocument();
  });
});
