import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Meeting } from "@crm/shared/api/meetings";
import { renderWithApp, stubApi, type ApiCall } from "@/components/records/test-utils";
import { MeetingLinkEditor, type LinkItem } from "./link-editor";
import { meetingKeys } from "./api";

const MEETING = "00000000-0000-4000-8000-0000000000f1";
const ADA = "00000000-0000-4000-8000-00000000000a";
const BEN = "00000000-0000-4000-8000-00000000000b";
const CLEO = "00000000-0000-4000-8000-00000000000c";
const actor = { kind: "user" as const, id: null, label: "Robin Example" };

const participants: LinkItem[] = [
  { id: ADA, label: "Ada Example", email: "ada@example.org" },
  { id: BEN, label: "Ben Example", email: null },
];

function meeting(overrides: Partial<Meeting> = {}): Meeting {
  return {
    id: MEETING,
    version: 4,
    access: "write",
    owner: null,
    team: null,
    tags: [],
    customFields: {},
    createdBy: actor,
    updatedBy: actor,
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
    title: "Garden planning",
    description: null,
    status: "planned",
    startAt: "2030-05-04T09:30:00.000Z",
    endAt: null,
    location: null,
    meetingUrl: null,
    notes: null,
    deal: null,
    participants: [],
    organizations: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function putHandler(result: (call: ApiCall) => Meeting) {
  return (call: ApiCall) => result(call);
}

describe("MeetingLinkEditor", () => {
  it("lists participants with their email address and links to them", async () => {
    stubApi({});
    renderWithApp(
      <MeetingLinkEditor meetingId={MEETING} version={4} kind="participants" items={participants} canWrite />,
    );
    const list = await screen.findByRole("list", { name: "Participants" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole("link", { name: "Ada Example" })).toHaveAttribute(
      "href",
      `/contacts/${ADA}`,
    );
    expect(within(items[0]!).getByText("ada@example.org")).toBeInTheDocument();
    expect(within(items[1]!).getByText("No email address")).toBeInTheDocument();
  });

  it("removes a participant by saving the remaining ones with the version", async () => {
    const user = userEvent.setup();
    const calls = stubApi({
      [`PUT /meetings/${MEETING}/participants`]: putHandler(() =>
        meeting({ version: 5, participants: [{ id: BEN, label: "Ben Example", email: null }] }),
      ),
    });
    const { queryClient } = renderWithApp(
      <MeetingLinkEditor meetingId={MEETING} version={4} kind="participants" items={participants} canWrite />,
    );
    await user.click(await screen.findByRole("button", { name: "Remove Ada Example" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
    const put = calls.find((call) => call.method === "PUT")!;
    expect(put.body).toEqual({ contactIds: [BEN], version: 4 });
    await waitFor(() =>
      expect(queryClient.getQueryData<Meeting>(meetingKeys.detail(MEETING))?.version).toBe(5),
    );
  });

  it("adds a participant found through search", async () => {
    const user = userEvent.setup();
    const calls = stubApi({
      "GET /search": () => ({
        results: [
          { type: "contact", id: ADA, title: "Ada Example", subtitle: "ada@example.org" },
          { type: "contact", id: CLEO, title: "Cleo Example", subtitle: null },
        ],
      }),
      [`PUT /meetings/${MEETING}/participants`]: putHandler((call) =>
        meeting({
          version: 5,
          participants: (call.body as { contactIds: string[] }).contactIds.map((id) => ({
            id,
            label: id,
            email: null,
          })),
        }),
      ),
    });
    renderWithApp(
      <MeetingLinkEditor meetingId={MEETING} version={4} kind="participants" items={participants} canWrite />,
    );
    await user.click(await screen.findByRole("combobox", { name: "Add participant" }));
    await user.type(screen.getByPlaceholderText("Search Contacts"), "Example");
    const option = await screen.findByRole("option", { name: /Cleo Example/ });
    // Linked participants are not offered again.
    expect(screen.queryByRole("option", { name: /Ada Example/ })).toBeNull();
    await user.click(option);
    await waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.method === "PUT")!.body).toEqual({
      contactIds: [ADA, BEN, CLEO],
      version: 4,
    });
    const search = calls.find((call) => call.path === "/search")!;
    expect(search.url.searchParams.get("types")).toBe("contact");
  });

  it("saves organizations with their own body", async () => {
    const user = userEvent.setup();
    const ORG = "00000000-0000-4000-8000-0000000000d1";
    const calls = stubApi({
      [`PUT /meetings/${MEETING}/organizations`]: putHandler(() => meeting({ version: 5 })),
    });
    renderWithApp(
      <MeetingLinkEditor
        meetingId={MEETING}
        version={4}
        kind="organizations"
        items={[{ id: ORG, label: "Hill School" }]}
        canWrite
      />,
    );
    expect(await screen.findByRole("link", { name: "Hill School" })).toHaveAttribute(
      "href",
      `/organizations/${ORG}`,
    );
    await user.click(screen.getByRole("button", { name: "Remove Hill School" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.method === "PUT")!.body).toEqual({ organizationIds: [], version: 4 });
  });

  it("is read-only without write access", async () => {
    stubApi({});
    renderWithApp(
      <MeetingLinkEditor
        meetingId={MEETING}
        version={4}
        kind="participants"
        items={participants}
        canWrite={false}
      />,
    );
    await screen.findByRole("list", { name: "Participants" });
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Add participant" })).toBeNull();
  });

  it("shows an empty state", async () => {
    stubApi({});
    renderWithApp(
      <MeetingLinkEditor meetingId={MEETING} version={1} kind="participants" items={[]} canWrite />,
    );
    expect(await screen.findByText("No participants yet.")).toBeInTheDocument();
  });
});
