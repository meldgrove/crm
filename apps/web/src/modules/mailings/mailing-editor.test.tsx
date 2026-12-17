import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Mailing, MailingAudiencePreview } from "@crm/shared/api/mailings";
import { renderWithApp, stubApi, type ApiCall } from "@/components/records/test-utils";
import { MailingEditor } from "./mailing-editor";

const ID = "00000000-0000-4000-8000-0000000000e1";
const VOLUNTEERS = "00000000-0000-4000-8000-0000000000b1";
const EMPTY = "00000000-0000-4000-8000-0000000000b2";

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) };
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const counts = {
  recipients: 0,
  pending: 0,
  sending: 0,
  sent: 0,
  failed: 0,
  suppressed: 0,
  bounced: 0,
  unknown: 0,
  cancelled: 0,
  opened: 0,
  clicked: 0,
};

function draft(overrides: Partial<Mailing> = {}): Mailing {
  return {
    id: ID,
    name: "Spring news",
    subject: "",
    bodyHtml: "<p>Hello {{contact.firstName}}</p>",
    status: "draft",
    audience: null,
    audienceLabel: null,
    template: null,
    account: null,
    trackOpens: false,
    trackClicks: false,
    scheduledAt: null,
    startedAt: null,
    completedAt: null,
    counts,
    lastError: null,
    owner: { id: "00000000-0000-4000-8000-0000000000a1", label: "Robin Example" },
    team: null,
    sentBy: null,
    access: "manage",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

const preview = (overrides: Partial<MailingAudiencePreview>): MailingAudiencePreview => ({
  recipients: 0,
  suppressed: 0,
  withoutEmail: 0,
  unreadable: 0,
  duplicates: 0,
  sample: [],
  ...overrides,
});

function routes(overrides: Record<string, (call: ApiCall) => unknown> = {}) {
  return {
    "GET /emails/accounts": () => ({ items: [] }),
    "GET /email-templates": () => ({ items: [], total: 0, page: 1, pageSize: 200 }),
    "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
    "GET /segments": () => ({
      items: [
        { id: VOLUNTEERS, name: "Volunteers", memberCount: 6 },
        { id: EMPTY, name: "Nobody", memberCount: 0 },
      ],
      total: 2,
      page: 1,
      pageSize: 200,
    }),
    [`POST /mailings/${ID}/audience-preview`]: ({ body }: ApiCall) => {
      const audience = (body as { audience: { segmentId?: string } | null }).audience;
      return audience?.segmentId === VOLUNTEERS
        ? preview({
            recipients: 5,
            suppressed: 2,
            withoutEmail: 1,
            duplicates: 1,
            sample: [
              { contactId: VOLUNTEERS, name: "Ada Moreno", email: "ada@example.org", suppressed: null },
            ],
          })
        : preview({});
    },
    [`PATCH /mailings/${ID}`]: ({ body }: ApiCall) => draft(body as Partial<Mailing>),
    ...overrides,
  };
}

const writes = (calls: ApiCall[]) =>
  calls.filter((call) => call.method === "POST" || call.method === "PATCH");

describe("MailingEditor", () => {
  it("can clear an unavailable segment without losing the new message", async () => {
    const calls = stubApi(routes());
    renderWithApp(<MailingEditor initialSegmentId={VOLUNTEERS} step="content" onStep={vi.fn()} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Subject"), "News");
    expect(await screen.findByText(/This segment is unavailable/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Next/ })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByLabelText("Subject")).toHaveValue("News");
    expect(screen.getByRole("button", { name: /Next/ })).toBeEnabled();
    expect(writes(calls)).toEqual([]);
  });

  it("shows a saved segment outside the first page of choices", async () => {
    stubApi(
      routes({
        "GET /segments": () => ({ items: [{ id: EMPTY, name: "Nobody", memberCount: 0 }], total: 250 }),
        [`GET /segments/${VOLUNTEERS}`]: () => ({ id: VOLUNTEERS, name: "Volunteers", memberCount: 6 }),
      }),
    );
    renderWithApp(
      <MailingEditor
        mailing={draft({ audience: { kind: "segment", segmentId: VOLUNTEERS } })}
        step="audience"
        onStep={vi.fn()}
      />,
    );
    const picker = await screen.findByRole("combobox", { name: "Segment" });
    await waitFor(() => expect(picker).toHaveTextContent("Volunteers"));
    expect(await screen.findByText("5 recipients")).toBeVisible();
  });

  it("names what is missing before a new draft is created", async () => {
    const calls = stubApi(routes());
    renderWithApp(<MailingEditor step="content" onStep={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Next/ }));
    expect(await screen.findByText("Enter a name.")).toBeInTheDocument();
    expect(screen.getByText("Enter a subject.")).toBeInTheDocument();
    expect(screen.getByText("Write the message.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Name"), "Autumn");
    await user.type(screen.getByLabelText("Subject"), "Hello");
    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(screen.queryByText("Enter a name.")).not.toBeInTheDocument());
    expect(screen.getByText("Write the message.")).toBeInTheDocument();
    expect(writes(calls)).toEqual([]);
    // Only the content step is reachable before the draft exists.
    expect(screen.queryByRole("button", { name: /Audience/ })).not.toBeInTheDocument();
  });

  it("saves changed content of a draft and moves on to the audience", async () => {
    const onStep = vi.fn();
    const calls = stubApi(routes());
    renderWithApp(<MailingEditor mailing={draft()} step="content" onStep={onStep} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Next/ }));
    expect(await screen.findByText("Enter a subject.")).toBeInTheDocument();
    expect(writes(calls)).toEqual([]);

    await user.type(screen.getByLabelText("Subject"), "Spring is here");
    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(onStep).toHaveBeenCalledWith("audience"));
    expect(writes(calls).map((call) => [call.method, call.path, call.body])).toEqual([
      [
        "PATCH",
        `/mailings/${ID}`,
        { subject: "Spring is here", expectedUpdatedAt: "2026-11-01T10:00:00.000Z" },
      ],
    ]);
  });

  it("needs an audience with recipients and shows its counts and warnings", async () => {
    const onStep = vi.fn();
    const calls = stubApi(routes());
    renderWithApp(<MailingEditor mailing={draft({ subject: "Hi" })} step="audience" onStep={onStep} />);
    const user = userEvent.setup();
    expect(await screen.findByText("Choose who receives the mailing.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Next/ }));
    expect(await screen.findByText("Choose recipients before you continue.")).toBeInTheDocument();
    expect(writes(calls)).toEqual([]);

    await user.click(screen.getByRole("radio", { name: /^Segment/ }));
    await user.click(screen.getByRole("combobox", { name: "Segment" }));
    await user.click(await screen.findByRole("option", { name: "Nobody (0)" }));
    expect(await screen.findByText("Nobody would receive this mailing yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() =>
      expect(screen.getAllByText("Nobody would receive this mailing yet.")).toHaveLength(2),
    );
    expect(onStep).not.toHaveBeenCalled();

    await user.click(screen.getByRole("combobox", { name: "Segment" }));
    await user.click(await screen.findByRole("option", { name: "Volunteers (6)" }));
    expect(await screen.findByText("5 recipients")).toBeInTheDocument();
    expect(
      screen.getByText("2 addresses opted out of mailings or bounced; they are skipped."),
    ).toBeInTheDocument();
    expect(screen.getByText("1 contacts have no email address.")).toBeInTheDocument();
    expect(screen.getByText("Contacts you can't see are left out.")).toBeInTheDocument();
    expect(screen.getByText(/1 contacts share an address/)).toBeInTheDocument();
    expect(screen.getByText("ada@example.org")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(onStep).toHaveBeenCalledWith("review"));
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.body).toEqual({
      audience: { kind: "segment", segmentId: VOLUNTEERS },
      expectedUpdatedAt: "2026-11-01T10:00:00.000Z",
    });
  });

  it("shows why an audience can't be used", async () => {
    stubApi(
      routes({
        [`POST /mailings/${ID}/audience-preview`]: () =>
          new Response(
            JSON.stringify({
              error: {
                code: "validation_error",
                message: "This segment's filter can't be used: Level can't be filtered with \"gt\"",
                fields: { filters: ["x"] },
              },
            }),
            { status: 422 },
          ),
      }),
    );
    renderWithApp(
      <MailingEditor
        mailing={draft({
          subject: "Hi",
          audience: { kind: "segment", segmentId: VOLUNTEERS },
          audienceLabel: "Volunteers",
        })}
        step="audience"
        onStep={vi.fn()}
      />,
    );
    expect(await screen.findByText(/This segment's filter can't be used/)).toBeInTheDocument();
  });
});
