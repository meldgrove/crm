import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Contact } from "@crm/shared/api/contacts";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { defaultTakeFromSource, MergeDialog } from "./merge-dialog";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const actor = { kind: "user" as const, id: null, label: "Robin Example" };

function contact(id: string, overrides: Partial<Contact>): Contact {
  return {
    id,
    version: 1,
    access: "manage",
    owner: null,
    team: null,
    tags: [],
    customFields: {},
    createdBy: actor,
    updatedBy: actor,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    name: "",
    firstName: null,
    lastName: null,
    salutation: null,
    email: null,
    additionalEmails: [],
    phone: null,
    mobile: null,
    jobTitle: null,
    addressStreet: null,
    addressPostalCode: null,
    addressCity: null,
    addressRegion: null,
    addressCountry: null,
    website: null,
    linkedinUrl: null,
    avatarUrl: null,
    birthday: null,
    notes: null,
    source: null,
    autoCreated: false,
    emailStatus: "active",
    organizations: [],
    ...overrides,
  };
}

const first = contact(A, {
  name: "Ada Example",
  firstName: "Ada",
  lastName: "Example",
  email: "ada@example.org",
  jobTitle: "Gardener",
  addressCity: "Springfield",
});
const second = contact(B, {
  name: "Ada Exampel",
  firstName: "Ada",
  lastName: "Exampel",
  email: "ada.example@example.org",
  phone: "+1 555 0100",
  addressCity: "Shelbyville",
});

const pair = {
  contact: { id: A, name: first.name, email: first.email },
  duplicate: { id: B, name: second.name, email: second.email },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stub() {
  return stubApi({
    [`GET /contacts/${A}`]: () => first,
    [`GET /contacts/${B}`]: () => second,
    "POST /contacts/merge": () => ({ ok: true }),
  });
}

describe("defaultTakeFromSource", () => {
  it("fills empty values of the kept contact", () => {
    expect(defaultTakeFromSource(first, second)).toEqual(["phone"]);
    expect(defaultTakeFromSource(second, first)).toEqual(["jobTitle"]);
  });
});

describe("MergeDialog", () => {
  it("merges the duplicate into the first contact with the chosen values", async () => {
    const calls = stub();
    const onMerged = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<MergeDialog pair={pair} open onOpenChange={onOpenChange} onMerged={onMerged} />);

    expect(await screen.findByRole("radio", { name: "Keep Ada Example" })).toBeChecked();
    expect(screen.getByText("Same in both")).toBeInTheDocument();

    const phone = screen.getByRole("radiogroup", { name: "Phone" });
    expect(within(phone).getByRole("radio", { name: "Use the value of Ada Exampel (Phone)" })).toBeChecked();
    const lastName = screen.getByRole("radiogroup", { name: "Last name" });
    expect(within(lastName).getByRole("radio", { name: "Last name: Ada Example" })).toBeChecked();

    await user.click(
      within(screen.getByRole("radiogroup", { name: "Email" })).getByRole("radio", {
        name: "Use the value of Ada Exampel (Email)",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Merge" }));

    await waitFor(() => expect(onMerged).toHaveBeenCalledWith(A));
    const merge = calls.find((call) => call.path === "/contacts/merge");
    expect(merge?.body).toEqual({ sourceId: B, targetId: A, takeFromSource: ["phone", "email"] });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("can keep the duplicate instead", async () => {
    const calls = stub();
    const user = userEvent.setup();
    renderWithApp(<MergeDialog pair={pair} open onOpenChange={() => undefined} />);

    await user.click(await screen.findByRole("radio", { name: "Keep Ada Exampel" }));
    const job = screen.getByRole("radiogroup", { name: "Job title" });
    expect(
      within(job).getByRole("radio", { name: "Use the value of Ada Example (Job title)" }),
    ).toBeChecked();
    await user.click(
      within(screen.getByRole("radiogroup", { name: "City" })).getByRole("radio", {
        name: "Use the value of Ada Example (City)",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Merge" }));

    await waitFor(() => expect(calls.some((call) => call.path === "/contacts/merge")).toBe(true));
    expect(calls.find((call) => call.path === "/contacts/merge")?.body).toEqual({
      sourceId: A,
      targetId: B,
      takeFromSource: ["jobTitle", "addressCity"],
    });
  });
});
