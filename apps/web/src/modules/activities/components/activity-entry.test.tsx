import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import type { Activity } from "@crm/shared/api/activities";
import { renderInApp, testMe } from "../test-helpers";
import { ActivityEntry } from "./activity-entry";

const CONTACT_ID = "00000000-0000-4000-8000-0000000000c1";
const EVENT_ID = "00000000-0000-4000-8000-0000000000e2";

function activity(overrides: Partial<Activity>): Activity {
  return {
    id: "00000000-0000-4000-8000-000000000a01",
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

afterEach(cleanup);

describe("ActivityEntry", () => {
  it("shows the details the CRM writes in words, not as stored values", async () => {
    renderInApp(
      <ul>
        <ActivityEntry
          owner={{ entityType: "contact", entityId: CONTACT_ID }}
          activity={activity({
            type: "registration",
            title: "Marked as not attended: Open day",
            related: { type: "event", id: EVENT_ID },
            metadata: { status: "no_show", previousStatus: "registered", eventId: EVENT_ID, custom: "kept" },
          })}
        />
      </ul>,
    );
    expect(await screen.findByText("Marked as not attended: Open day")).toBeInTheDocument();
    expect(screen.getByText("Status")).toBeInTheDocument();
    expect(screen.getByText("No-show")).toBeInTheDocument();
    expect(screen.getByText("Before")).toBeInTheDocument();
    expect(screen.getByText("Registered")).toBeInTheDocument();
    expect(screen.queryByText("no_show")).not.toBeInTheDocument();
    // Unknown keys and values stay as they are.
    expect(screen.getByText("Custom")).toBeInTheDocument();
    expect(screen.getByText("kept")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open event" })).toHaveAttribute("href", `/events/${EVENT_ID}`);
  });

  it("translates form outcomes and email origins", async () => {
    renderInApp(
      <ul>
        <ActivityEntry
          owner={{ entityType: "contact", entityId: CONTACT_ID }}
          activity={activity({
            type: "form_submission",
            title: "Volunteer sign-up",
            metadata: { outcome: "matched", origin: "sent", direction: "inbound" },
          })}
        />
      </ul>,
    );
    expect(await screen.findByText("Unverified match")).toBeInTheDocument();
    expect(screen.getByText("From the CRM")).toBeInTheDocument();
    expect(screen.getByText("Received")).toBeInTheDocument();
  });
});

it("renders approved attendance with both source links and no edit controls", async () => {
  renderInApp(
    <ul>
      <ActivityEntry
        owner={{ entityType: "contact", entityId: CONTACT_ID }}
        activity={activity({
          type: "attendance",
          title: "Workshop",
          actor: { kind: "system", id: null, label: null },
          metadata: {
            sources: [
              { provider: "event", url: "https://event.example.org/" },
              { provider: "zoom", url: "https://zoom.us/account/report" },
            ],
          },
        })}
      />
    </ul>,
  );
  expect(await screen.findByText("Attended")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Event" })).toHaveAttribute("rel", "noopener noreferrer");
  expect(screen.getByRole("link", { name: "Zoom Meetings" })).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
