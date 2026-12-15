import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Activity } from "@crm/shared/api/activities";
import { unfinishedDate } from "@/components/records/test-utils";
import { mockApi, renderInApp, testMe } from "../test-helpers";
import { RecordTimeline } from "./record-timeline";

const CONTACT_ID = "00000000-0000-4000-8000-0000000000c1";
const EMAIL_ID = "00000000-0000-4000-8000-0000000000e1";

let sequence = 0;
function activity(overrides: Partial<Activity>): Activity {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    entityType: "contact",
    entityId: CONTACT_ID,
    type: "note",
    title: null,
    body: null,
    occurredAt: new Date().toISOString(),
    metadata: {},
    related: null,
    actor: { kind: "user", id: testMe.user.id, label: "Ada Example" },
    canEdit: false,
    entityLabel: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RecordTimeline", () => {
  it("shows entries grouped by day, links related records, filters by type and loads more", async () => {
    const today = activity({
      type: "call",
      title: "Called about the garden",
      body: "Will come on Saturday.",
    });
    const email = activity({
      type: "email",
      title: null,
      metadata: { subject: "Volunteer schedule", direction: "outbound" },
      related: { type: "email", id: EMAIL_ID },
      occurredAt: "2026-03-01T10:00:00.000Z",
    });
    const older = activity({
      type: "system",
      title: "Contact created",
      occurredAt: "2026-02-01T10:00:00.000Z",
    });
    const calls = mockApi({
      "GET /activities": ({ url }) => {
        if (url.searchParams.get("types") === "call") return { items: [today], nextCursor: null };
        if (url.searchParams.get("cursor") === "page-2") return { items: [older], nextCursor: null };
        return { items: [today, email], nextCursor: "page-2" };
      },
    });

    const user = userEvent.setup();
    renderInApp(<RecordTimeline entityType="contact" entityId={CONTACT_ID} canWrite={false} />);

    expect(await screen.findByText("Called about the garden")).toBeInTheDocument();
    expect(screen.getByText("Will come on Saturday.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Today" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "2026-03-01" })).toBeInTheDocument();
    expect(screen.getByText("Volunteer schedule")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open email" })).toHaveAttribute("href", `/emails/${EMAIL_ID}`);
    expect(screen.getByText("Direction")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add note" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit entry" })).not.toBeInTheDocument();
    expect(calls[0]!.url.searchParams.get("entityType")).toBe("contact");
    expect(calls[0]!.url.searchParams.get("entityId")).toBe(CONTACT_ID);

    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Contact created")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();

    const filters = screen.getByRole("toolbar", { name: "Filter by type" });
    await user.click(within(filters).getByRole("button", { name: "Call" }));
    await waitFor(() => expect(screen.queryByText("Volunteer schedule")).not.toBeInTheDocument());
    expect(calls.some((call) => call.url.searchParams.get("types") === "call")).toBe(true);
    expect(screen.getByText("Called about the garden")).toBeInTheDocument();
  });

  it("adds a note and refreshes the timeline", async () => {
    let items: Activity[] = [];
    const calls = mockApi({
      "GET /activities": () => ({ items, nextCursor: null }),
      "POST /activities": ({ body }) => {
        const created = activity({ ...(body as Partial<Activity>), canEdit: true });
        items = [created];
        return created;
      },
    });
    const user = userEvent.setup();
    renderInApp(<RecordTimeline entityType="contact" entityId={CONTACT_ID} canWrite />);

    expect(await screen.findByText("No activity yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add note" }));
    expect(await screen.findByText("Add a title or a text")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    await user.type(screen.getByLabelText(/^Title/), "Met at the repair café");
    await user.type(screen.getByLabelText("Text"), "Offered to help with bikes.");
    expect(screen.getByText("Time zone: UTC")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add note" }));

    expect(await screen.findByText("Met at the repair café")).toBeInTheDocument();
    const post = calls.find((call) => call.method === "POST")!;
    expect(post.body).toEqual({
      entityType: "contact",
      entityId: CONTACT_ID,
      type: "note",
      title: "Met at the repair café",
      body: "Offered to help with bikes.",
    });
    expect(screen.getByLabelText(/^Title/)).toHaveValue("");
  });

  it("logs calls at a chosen time in the person's time zone", async () => {
    const calls = mockApi({
      "GET /activities": () => ({ items: [], nextCursor: null }),
      "POST /activities": ({ body }) => activity({ ...(body as Partial<Activity>) }),
    });
    const user = userEvent.setup();
    renderInApp(<RecordTimeline entityType="organization" entityId={CONTACT_ID} canWrite />);
    await screen.findByText("No activity yet");
    expect(calls[0]!.url.searchParams.get("include")).toBe("contacts");

    const kinds = screen.getByRole("radiogroup", { name: "Entry type" });
    await user.click(within(kinds).getByRole("radio", { name: "Call" }));
    await user.type(screen.getByLabelText(/^Title/), "Budget call");
    const when = screen.getByLabelText("When");
    await user.clear(when);
    unfinishedDate(when);
    await user.click(screen.getByRole("button", { name: "Log call" }));
    expect(await screen.findByText("Complete the date or clear it")).toBeInTheDocument();
    unfinishedDate(when, false);
    fireEvent.change(when, { target: { value: "0026-05-04T09:15" } });
    await user.click(screen.getByRole("button", { name: "Log call" }));
    expect(await screen.findByText("Enter the year with four digits")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    fireEvent.change(when, { target: { value: "2026-05-04T09:15" } });
    await user.click(screen.getByRole("button", { name: "Log call" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    expect(calls.find((call) => call.method === "POST")!.body).toMatchObject({
      entityType: "organization",
      type: "call",
      title: "Budget call",
      body: null,
      occurredAt: "2026-05-04T09:15:00.000Z",
    });

    await user.click(screen.getByRole("switch"));
    await waitFor(() => expect(calls.at(-1)!.url.searchParams.get("include")).toBeNull());
  });

  it("edits and deletes the person's own entries", async () => {
    const own = activity({ title: "Draft", body: "First version", canEdit: true });
    const calls = mockApi({
      "GET /activities": () => ({ items: [own], nextCursor: null }),
      [`PATCH /activities/${own.id}`]: ({ body }) => ({ ...own, ...(body as object) }),
      [`DELETE /activities/${own.id}`]: () => ({ ok: true }),
    });
    const user = userEvent.setup();
    renderInApp(<RecordTimeline entityType="contact" entityId={CONTACT_ID} canWrite />);

    await user.click(await screen.findByRole("button", { name: "Edit entry" }));
    const editor = screen.getByRole("button", { name: "Save" }).closest("form")!;
    const body = within(editor).getByLabelText("Text");
    await user.clear(body);
    await user.type(body, "Second version");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")!.body).toEqual({
      title: "Draft",
      body: "Second version",
    });

    await user.click(await screen.findByRole("button", { name: "Delete entry" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
  });

  it("keeps an entry that is being edited when a background read fails", async () => {
    const own = activity({ title: "Draft", body: "First version", canEdit: true });
    let down = false;
    mockApi({
      "GET /activities": () =>
        down ? new Response("{}", { status: 503 }) : { items: [own], nextCursor: null },
    });
    const user = userEvent.setup();
    const { queryClient } = renderInApp(
      <RecordTimeline entityType="contact" entityId={CONTACT_ID} canWrite />,
    );
    await user.click(await screen.findByRole("button", { name: "Edit entry" }));
    const editor = screen.getByRole("button", { name: "Save" }).closest("form")!;
    await user.type(within(editor).getByLabelText("Text"), ", longer");

    down = true;
    await act(() => queryClient.invalidateQueries({ queryKey: ["activities"] }));
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ["activities"] })
          .some((query) => query.state.status === "error"),
      ).toBe(true),
    );
    expect(within(editor).getByLabelText("Text")).toHaveValue("First version, longer");
    expect(editor).toBeInTheDocument();
  });
});
