import { describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { RegistrationsTab } from "./tabs/registrations-tab";
import { EVENT_ID, testEvent, testList, testRegistration } from "./test-fixtures";

describe("registrations tab", () => {
  it("lists registrations with status, invitations and unverified matches, and searches on the server", async () => {
    const invited = testRegistration("00000000-0000-4000-8000-0000000000a1", "Ada Example", {
      status: "pending",
      invitedAt: "2027-05-01T10:00:00.000Z",
    });
    const waiting = testRegistration("00000000-0000-4000-8000-0000000000b1", "Ben Example", {
      status: "waitlisted",
      waitlistPosition: 1,
      unverifiedMatch: true,
    });
    const calls = stubApi({
      [`GET /events/${EVENT_ID}/registrations`]: () =>
        testList([invited, waiting], { pending: 1, waitlisted: 1, invited: 1 }),
      [`GET /events/${EVENT_ID}/invitations`]: () => ({ items: [] }),
    });
    renderWithApp(<RegistrationsTab event={testEvent()} canWrite />);
    expect(await screen.findByText("Ada Example")).toBeInTheDocument();
    expect(screen.getByText("Invited")).toBeInTheDocument();
    expect(screen.getByText("No answer")).toBeInTheDocument();
    expect(screen.getByText("#1 on the waitlist")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Unverified email match" })).toBeInTheDocument();
    expect(screen.getByText(/2 of 20 places taken/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Ben Example" })).toBeInTheDocument();

    await userEvent.type(screen.getByRole("searchbox", { name: "Search by name or email…" }), "ben");
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.path.endsWith("/registrations") && call.url.searchParams.get("q") === "ben",
        ),
      ).toBe(true),
    );
  });

  it("hides changes from people who can't write", async () => {
    stubApi({
      [`GET /events/${EVENT_ID}/registrations`]: () =>
        testList([testRegistration("00000000-0000-4000-8000-0000000000a1", "Ada Example")]),
      [`GET /events/${EVENT_ID}/invitations`]: () => ({ items: [] }),
    });
    renderWithApp(<RegistrationsTab event={testEvent({ access: "read" })} canWrite={false} />, {
      role: "viewer",
    });
    expect(await screen.findByText("Ada Example")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add registration" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export CSV" })).not.toBeInTheDocument();
  });
});
