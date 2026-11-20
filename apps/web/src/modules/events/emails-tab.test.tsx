import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EmailSchedule } from "@crm/shared/api/events";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { EmailsTab } from "./tabs/emails-tab";
import { RegistrationsTab } from "./tabs/registrations-tab";
import { EVENT_ID, testEvent, testList } from "./test-fixtures";

function schedule(id: string, subject: string, overrides: Partial<EmailSchedule> = {}): EmailSchedule {
  return {
    id,
    eventId: EVENT_ID,
    kind: "reminder",
    statuses: ["registered"],
    segment: null,
    template: null,
    subject,
    bodyHtml: "<p>Hi</p>",
    scheduledAt: "2027-05-01T10:00:00.000Z",
    status: "pending",
    mailingId: null,
    lastError: null,
    invitationId: null,
    createdBy: null,
    createdAt: "2027-04-01T10:00:00.000Z",
    updatedAt: "2027-04-01T10:00:00.000Z",
    ...overrides,
  };
}

const SCHEDULES = [
  schedule("00000000-0000-4000-8000-0000000000c1", "To registrations"),
  schedule("00000000-0000-4000-8000-0000000000c2", "To a segment", {
    statuses: [],
    segment: { id: "00000000-0000-4000-8000-0000000000d1", label: "Gardeners" },
  }),
];

function stubEmails() {
  stubApi({
    [`GET /events/${EVENT_ID}/emails`]: () => ({ items: SCHEDULES }),
    ["GET /email-templates"]: () => ({ items: [], total: 0, page: 1, pageSize: 200 }),
  });
}

const item = async (subject: string) =>
  within((await screen.findByText(subject)).closest("li") as HTMLElement);

describe("event emails to a segment", () => {
  it("are for people who can send mailings: members email registrations only", async () => {
    stubEmails();
    renderWithApp(<EmailsTab event={testEvent()} canWrite />, { role: "member" });
    const segmentEmail = await item("To a segment");
    expect(segmentEmail.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(segmentEmail.getByRole("button", { name: "Cancel email" })).toBeInTheDocument();
    expect((await item("To registrations")).getByRole("button", { name: "Edit" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Schedule email" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: "Registrations with these statuses" })).toBeChecked();
    expect(within(dialog).queryByRole("radio", { name: "A segment" })).not.toBeInTheDocument();
  });

  it("are offered to managers", async () => {
    stubEmails();
    renderWithApp(<EmailsTab event={testEvent()} canWrite />, { role: "manager" });
    expect((await item("To a segment")).getByRole("button", { name: "Edit" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Schedule email" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: "A segment" })).toBeInTheDocument();
  });

  it("include the invitation email of a segment invitation", async () => {
    stubApi({
      [`GET /events/${EVENT_ID}/registrations`]: () => testList([]),
      [`GET /events/${EVENT_ID}/invitations`]: () => ({ items: [] }),
    });
    const { unmount } = renderWithApp(<RegistrationsTab event={testEvent()} canWrite />, { role: "member" });
    await userEvent.click(await screen.findByRole("button", { name: "Invite a segment" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Send an invitation email" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
    unmount();

    renderWithApp(<RegistrationsTab event={testEvent()} canWrite />, { role: "manager" });
    await userEvent.click(await screen.findByRole("button", { name: "Invite a segment" }));
    expect(await screen.findByRole("checkbox", { name: "Send an invitation email" })).toBeChecked();
  });
});
