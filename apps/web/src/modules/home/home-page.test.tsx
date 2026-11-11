import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import type { Dashboard } from "@crm/shared/api/dashboard";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { HomePage } from "./home-page";

const empty: Dashboard = {
  counts: { contacts: 0, organizations: 0, openDeals: 0 },
  myDeals: { count: 0, totals: [], next: [] },
  pipeline: null,
  upcomingMeetings: [],
  upcomingEvents: [],
  recentActivity: [],
  myRecords: [],
};

const filled: Dashboard = {
  counts: { contacts: 12, organizations: 3, openDeals: 2 },
  myDeals: {
    count: 2,
    totals: [{ currency: "EUR", total: 1500, weighted: 600 }],
    next: [
      {
        id: "00000000-0000-4000-8000-000000000d01",
        title: "Garden grant",
        amount: 1000,
        currency: "EUR",
        probability: 50,
        expectedCloseDate: "2026-12-01",
        stage: { id: "00000000-0000-4000-8000-000000000s01", name: "Applied" },
        organization: { id: "00000000-0000-4000-8000-000000000o01", label: "Green Garden Club" },
      },
    ],
  },
  pipeline: {
    id: "00000000-0000-4000-8000-000000000p01",
    name: "Grants",
    stages: [
      {
        id: "00000000-0000-4000-8000-000000000s01",
        name: "Applied",
        kind: "open",
        color: "gray",
        count: 2,
        totals: [{ currency: "EUR", total: 1500 }],
      },
      {
        id: "00000000-0000-4000-8000-000000000s02",
        name: "Won",
        kind: "won",
        color: "green",
        count: 0,
        totals: [],
      },
    ],
  },
  upcomingMeetings: [
    {
      id: "00000000-0000-4000-8000-000000000m01",
      title: "Board check-in",
      startAt: "2026-11-20T09:00:00.000Z",
      endAt: null,
      location: "Library",
      isOwner: false,
    },
  ],
  upcomingEvents: [
    {
      id: "00000000-0000-4000-8000-000000000e01",
      title: "Spring fair",
      startAt: "2027-04-01T10:00:00.000Z",
      timeZone: "UTC",
      capacity: 50,
      registered: 20,
      waitlisted: 0,
    },
  ],
  recentActivity: [
    {
      id: "00000000-0000-4000-8000-000000000a01",
      type: "note",
      title: null,
      occurredAt: "2026-11-10T09:00:00.000Z",
      actor: { kind: "import", id: null, label: null },
      record: { type: "contact", id: "00000000-0000-4000-8000-000000000c01", label: "Ada Moreno" },
    },
  ],
  myRecords: [
    {
      type: "organization",
      id: "00000000-0000-4000-8000-000000000o01",
      label: "Green Garden Club",
      updatedAt: "2026-11-10T09:00:00.000Z",
    },
  ],
};

describe("HomePage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("guides an administrator of a new organization", async () => {
    stubApi({ "GET /dashboard": () => empty });
    renderWithApp(<HomePage />, { role: "admin" });
    expect(await screen.findByRole("heading", { name: "Get started" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Import contacts/ })).toHaveAttribute(
      "href",
      "/admin/import-export",
    );
    expect(screen.getByRole("link", { name: /Add a contact/ })).toHaveAttribute("href", "/contacts/new");
    expect(screen.getAllByRole("link", { name: /Create a pipeline/ })[0]).toHaveAttribute(
      "href",
      "/admin/pipelines",
    );
    expect(screen.getByText("No open deals of yours.")).toBeInTheDocument();
    expect(screen.getByText("No upcoming meetings.")).toBeInTheDocument();
    expect(screen.getByText("No activity yet.")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Quick actions" })).toBeInTheDocument();
  });

  it("guides members without administration links", async () => {
    stubApi({ "GET /dashboard": () => empty });
    renderWithApp(<HomePage />, { role: "member" });
    expect(await screen.findByRole("link", { name: /Add a contact/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Import contacts/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Create a pipeline/ })).not.toBeInTheDocument();
    expect(screen.getByText(/An administrator sets up pipelines/)).toBeInTheDocument();
  });

  it("tells viewers that records will appear, without create actions", async () => {
    stubApi({ "GET /dashboard": () => empty });
    renderWithApp(<HomePage />, { role: "viewer" });
    expect(await screen.findByText(/Records appear here once your team adds them/)).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Quick actions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Add a contact/ })).not.toBeInTheDocument();
  });

  it("shows totals, deals, the pipeline as a table, schedule and activity with links", async () => {
    stubApi({ "GET /dashboard": () => filled });
    renderWithApp(<HomePage />, { role: "member" });
    expect(await screen.findByRole("link", { name: "Garden grant" })).toHaveAttribute(
      "href",
      "/deals/00000000-0000-4000-8000-000000000d01",
    );
    expect(screen.queryByRole("heading", { name: "Get started" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Contacts\s*12/ })).toHaveAttribute("href", "/contacts");
    const table = screen.getByRole("table", { name: "Deals per stage" });
    expect(table).toHaveTextContent("Applied");
    expect(table).toHaveTextContent("Won (won)");
    expect(screen.getByRole("link", { name: "Board check-in" })).toHaveAttribute(
      "href",
      "/meetings/00000000-0000-4000-8000-000000000m01",
    );
    expect(screen.getByText("Participant")).toBeInTheDocument();
    expect(screen.getByText("20 of 50 registered")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ada Moreno" })).toHaveAttribute(
      "href",
      "/contacts/00000000-0000-4000-8000-000000000c01",
    );
    expect(screen.getByText("Note")).toBeInTheDocument();
  });
});
