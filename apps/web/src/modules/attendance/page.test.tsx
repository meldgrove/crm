import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { mockApi, renderInApp, testMe } from "../activities/test-helpers";
import { AttendancePage } from "./page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const event = {
  id: "source-id",
  provider: "event",
  ref: "a1",
  sourceUrl: "https://event.example.org/?event=abc",
  occurredAt: "2026-03-04T14:00:00Z",
  title: null,
  audience: null,
  meetingId: null,
  teamId: null,
  pending: 1,
  linked: 0,
  version: 1,
  issue: null,
  eventOccurrenceId: null,
};
const settings = { sources: [], occurrences: [event] };
it("keeps an unapproved occurrence hidden and resolves a guest only after an explicit decision", async () => {
  const calls = mockApi({
    "GET /attendance/settings": () => settings,
    "GET /teams": () => ({ items: [] }),
    "GET /attendance/review": () => ({
      items: [{ id: "guest-id", version: 2, participantRef: "join:1", email: null }],
      next: null,
    }),
    "POST /attendance/review/guest-id": () => ({ ok: true }),
  });
  renderInApp(<AttendancePage />);
  const review = await screen.findByRole("button", { name: "Review matches" });
  expect(screen.getByRole("combobox", { name: "Who can see it" })).toHaveTextContent("Hidden");
  expect(screen.queryByText("join:1")).not.toBeInTheDocument();
  fireEvent.click(review);
  expect(await screen.findByText("No email provided")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Link contact" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ action: "dismiss", version: 2 }),
  );
});
it("warns before removing a meeting and omits retained secrets", async () => {
  const configured = {
    sources: [
      {
        provider: "zoom",
        account: "abc",
        clientId: "client",
        meetingIds: ["123456789"],
        issue: "credentials",
      },
    ],
    occurrences: [],
  };
  const calls = mockApi({
    "GET /attendance/settings": () => configured,
    "PUT /attendance/settings": () => configured,
  });
  const { queryClient } = renderInApp(<AttendancePage />);
  queryClient.setQueryData(["me"], { ...testMe, user: { ...testMe.user, role: "superadmin" } });
  const field = await screen.findByLabelText("Meeting IDs, separated by commas");
  expect(screen.queryByLabelText("Event origin")).not.toBeInTheDocument();
  expect(screen.getByText(/Incomplete. Check credentials/)).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.submit(field.closest("form")!);
  expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      action: "zoom",
      accountId: "abc",
      clientId: "client",
      meetingIds: [],
    }),
  );
});

it("keeps the existing standalone Event connection manageable", async () => {
  const source = { provider: "event", account: "https://event.example.org", meetingIds: [] };
  mockApi({ "GET /attendance/settings": () => ({ sources: [source], occurrences: [] }) });
  const { queryClient } = renderInApp(<AttendancePage />);
  queryClient.setQueryData(["me"], { ...testMe, user: { ...testMe.user, role: "superadmin" } });
  expect(await screen.findByLabelText("Event origin")).toHaveValue(source.account);
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeEnabled();
});
