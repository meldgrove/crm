import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi, testMe } from "@/components/records/test-utils";
import { LocaleContext, translate } from "@/i18n";
import { draft, type Details } from "@crm/shared/api/events";
import { ContactRegistrations } from "./contact-registrations";
import { Register } from "./guest";
import { EventEditor } from "./editor";
import { EventDetails } from "./details";
import { Invitations } from "./invitations";
import { messages } from "./messages";
import { csvEmails } from "./invitation-import";
import { participantCsv } from "./participants";

const email = "guest@example.org";
const details: Details = {
  publicUrl: "https://forms.example.org/e/first",
  event: {
    id: "first",
    title: "Meet the team",
    visibility: "public",
    status: "published",
    description: "",
    question: "",
    revision: 2,
    fields: [],
    reminder_hours: 24,
    rsvp_hours: 48,
  },
  sessions: [
    {
      id: "morning",
      title: "Breakfast",
      capacity: 20,
      location: "Office",
      meetingUrl: "",
      starts: "2090-03-01T10:00:00.000Z",
      ends: "2090-03-01T11:00:00.000Z",
    },
  ],
  people: [
    {
      id: "guest",
      occurrence_id: "morning",
      email,
      name: "Dana",
      state: "registered",
      answers: {},
      answer: "",
      deliveries: [],
    },
  ],
};
afterEach(() => vi.unstubAllGlobals());

it("a public signup requires a checked answer and reports the same confirmation prompt for any address", async () => {
  const calls = stubApi({
    "POST /public/event-api/public/first": () => ({
      sessions: details.sessions,
      event: {
        ...details.event,
        fields: [
          {
            id: "choice",
            type: "multiple",
            required: true,
            label: "Topic",
            options: ["Networking", "Talks"],
          },
        ],
      },
    }),
    "POST /public/event-api/register/morning": () => ({ ok: true }),
  });
  const user = userEvent.setup();
  render(<Register id="first" token="" />);
  await user.type(await screen.findByLabelText("Name"), "Dana");
  await user.type(screen.getByLabelText("Email"), email);
  await user.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Please answer");
  expect(calls).toHaveLength(1);
  await user.click(screen.getByRole("checkbox", { name: "Talks" }));
  await user.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByText(/Check your email/)).toBeInTheDocument();
  expect(calls.at(-1)?.body).toEqual({ revision: 2, email, name: "Dana", answers: { choice: ["Talks"] } });
});

it("uses the replacement invitation link only in the POST body, also when cancelling", async () => {
  const calls = stubApi({
    "POST /public/event-api/public/first": ({ body }) => ({
      ...details,
      person: { email, state: (body as { token: string }).token === "new-token" ? "registered" : "invited" },
    }),
    "POST /public/event-api/register/morning": () => ({ state: "registered", token: "new-token" }),
    "POST /public/event-api/cancel": () => ({ ok: true }),
  });
  const user = userEvent.setup();
  render(
    <LocaleContext.Provider value="de">
      <Register id="first" token="invitation-token" />
    </LocaleContext.Provider>,
  );
  await user.type(await screen.findByLabelText("Name"), "Dana");
  expect(screen.getByLabelText("E-Mail-Adresse")).toHaveAttribute("readonly");
  await user.click(screen.getByRole("button", { name: "Anmelden" }));
  await user.click(await screen.findByRole("button", { name: "Anmeldung stornieren" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Anmeldung stornieren" }),
  );
  expect(await screen.findByText("Anmeldung storniert.")).toBeInTheDocument();
  expect(calls.at(-1)?.body).toEqual({ token: "new-token" });
  expect(calls.every((call) => !call.url.href.includes("token"))).toBe(true);
});

it("sends a segment invitation only after preview, retaining only eligible addresses", async () => {
  const refresh = vi.fn();
  const calls = stubApi({
    "GET /segments": () => ({ total: 1, items: [{ id: "partners", name: "Partners", memberCount: 2 }] }),
    "POST /events/invite/morning/bulk": () => ({
      queued: 1,
      rows: [
        { email, status: "ready" },
        { email: "optout@example.org", status: "suppressed" },
      ],
    }),
  });
  const user = userEvent.setup();
  renderWithApp(<Invitations canInviteSegments session="morning" revision={2} refresh={refresh} />, {
    role: "manager",
  });
  await user.click(await screen.findByRole("button", { name: "Invite people" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Invite people" }), "segment");
  await user.click(screen.getByRole("combobox", { name: "CRM segment" }));
  await user.click(await screen.findByText("Partners"));
  await user.click(screen.getByRole("button", { name: "Preview invitations" }));
  expect(await screen.findByText("Excluded from invitations")).toBeInTheDocument();
  expect(calls.filter((call) => call.method === "POST").map((c) => c.body)).toEqual([
    { action: "preview", revision: 2, segmentId: "partners" },
  ]);
  await user.click(screen.getByRole("button", { name: "Queue 1 invitation" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(calls.at(-1)?.body).toEqual({ action: "send", revision: 2, segmentId: "partners", emails: [email] });
});

it("shows a roster without exposing CRM records and posts check-in on the participant", async () => {
  const calls = stubApi({ "POST /events/participants/guest": () => ({ ok: true }) });
  const user = userEvent.setup();
  const legacy = { ...details.people[0]!, id: "absent", name: "Alex", email: null, state: "no_show" };
  renderWithApp(
    <EventDetails
      data={{ ...details, people: [...details.people, legacy] }}
      canInviteSegments={false}
      refresh={vi.fn()}
    />,
  );
  expect(await screen.findByText("No-show")).toBeInTheDocument();
  expect(await screen.findByText("Dana")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Public registration/ })).toHaveAttribute(
    "href",
    details.publicUrl,
  );
  expect(screen.queryByRole("link", { name: "Dana" })).not.toBeInTheDocument();
  expect(screen.getByText("2 / 20")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Check in" }));
  await waitFor(() => expect(calls[0]?.body).toEqual({ action: "check-in" }));
  await user.click(screen.getByRole("button", { name: "Invite people" }));
  expect(screen.queryByText("CRM segment")).not.toBeInTheDocument();
});

it("keeps typed edits when the server rejects an outdated event, and hides optional reminders when off", async () => {
  const calls = stubApi({
    "GET /events/first": () => ({ ...details, event: { ...details.event, revision: 3 } }),
    "POST /events/first/edit": () =>
      Response.json({ error: { message: "Changed", code: "conflict" } }, { status: 409 }),
  });
  const user = userEvent.setup();
  const { queryClient } = renderWithApp(<EventEditor details={details} />);
  queryClient.setQueryData(["me"], { ...testMe(), modules: { automation: false } });
  const input = await screen.findByLabelText("Event name");
  expect(screen.queryByLabelText("Guests with a confirmed place")).not.toBeInTheDocument();
  await user.type(input, " again");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save changes" }),
  );
  expect(await screen.findByText(/Someone else changed/)).toBeInTheDocument();
  expect(input).toHaveValue("Meet the team again");
  expect(calls[0]?.body).toMatchObject({ title: "Meet the team again", revision: 2 });
  expect(calls[0]?.body).not.toHaveProperty("reminderHours");
});

it("reads a quoted CSV email column and escapes formulas in participant exports", () => {
  const t = translate(messages, "en");
  expect(csvEmails(t, 'Name;Email\r\n"Example, Guest";guest@example.org')).toEqual([email]);
  expect(() => csvEmails(t, "one,two\nnot an,email")).toThrow("Email column");
  expect(participantCsv({ ...details, people: [{ ...details.people[0]!, name: "=1+1" }] })).toContain(
    '"\'=1+1"',
  );
});

it("creates a valid invitation-only draft with separate booking and RSVP reminders", async () => {
  const calls = stubApi({ "POST /events": () => ({ id: "first" }) });
  const user = userEvent.setup();
  renderWithApp(<EventEditor />);
  await user.type(await screen.findByLabelText("Event name"), "Welcome");
  await user.type(screen.getByLabelText("Session name"), "Opening");
  fireEvent.change(screen.getByLabelText("Start"), { target: { value: "2090-03-01T10:00" } });
  fireEvent.change(screen.getByLabelText("End"), { target: { value: "2090-03-01T11:00" } });
  expect(screen.getByLabelText("Guests with a confirmed place")).toHaveValue(24);
  const reminder = screen.getByLabelText(/Invited guests who/);
  expect(reminder).toHaveValue(0);
  await user.clear(reminder);
  await user.type(reminder, "48");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(draft.parse(calls[0]?.body)).toMatchObject({
    title: "Welcome",
    visibility: "invitation",
    reminderHours: 24,
    rsvpHours: 48,
  });
});

it("shows current RSVP details on the contact and hides the panel when Events is disabled", async () => {
  const calls = stubApi({
    "GET /events/by-contact/guest": () => ({
      items: [
        {
          eventId: "first",
          title: "Meet the team",
          session: "Breakfast",
          starts: details.sessions[0]!.starts,
          state: "registered",
        },
      ],
    }),
  });
  const { queryClient } = renderWithApp(
    <ContactRegistrations entityType="contact" entityId="guest" canWrite={false} />,
  );
  expect(await screen.findByText("Registered")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Meet the team" })).toHaveAttribute("href", "/events?event=first");
  queryClient.setQueryData(["me"], { ...testMe(), modules: { events: false } });
  await waitFor(() => expect(screen.queryByText("Registered")).not.toBeInTheDocument());
  expect(calls).toHaveLength(1);
});
